// The one way the app calls Ollama.
//
// Every call — chat, structured output, embeddings, streams — goes through a
// process-wide gate so the app never asks Ollama for more work than it runs
// at once (`OLLAMA_NUM_PARALLEL`, the same number `start.sh` gives Ollama).
// Before this, each service ran its own pool: generation's map step, the
// embedder's 2 workers, the reindex loop's 3, chat on top. Nothing enforced
// the sum, and nothing could time out: a hung Ollama left a video `pending`
// forever.
//
// Rules:
// - Slots are taken per call, never per job. A job that holds a slot while
//   its map step asks for more would deadlock the gate.
// - Two lanes. `interactive` (a person is waiting: chat, query rewrite,
//   query embedding) is served before `background` (generation, reading
//   mode, digests, backfills). Background work can wait behind a busy chat;
//   that is the point.
// - The timeout starts once the call holds a slot, so waiting in line never
//   counts against it.
// - The signal reaches the HTTP request: `ollamaChatAdapter` builds an
//   `ollama` client whose `fetch` carries it. `@tanstack/ai`'s own
//   `abortController` is only checked between stream chunks, so it can't
//   stop a request that never answers.
// - Errors are classified once, here (`OllamaCallError.kind`), so callers
//   branch on a kind instead of matching strings.

import { AsyncLocalStorage } from 'node:async_hooks';
import { Ollama } from 'ollama';
import { createOllamaChat, type OllamaTextAdapter } from '@tanstack/ai-ollama';
import { OLLAMA_HOST, OLLAMA_PARALLEL } from '#/lib/env';

export type OllamaLane = 'interactive' | 'background';

export type OllamaErrorKind =
  | 'unreachable'
  | 'model-missing'
  | 'timeout'
  | 'aborted'
  | 'other';

export class OllamaCallError extends Error {
  readonly kind: OllamaErrorKind;
  constructor(kind: OllamaErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'OllamaCallError';
    this.kind = kind;
  }
}

// Upper bounds, not expectations. A summary of a long transcript on a laptop
// can take minutes; these exist so a hung Ollama fails instead of hanging.
export const OLLAMA_TIMEOUTS = {
  embed: 60_000,
  interactive: 120_000,
  stream: 300_000,
  job: 600_000,
} as const;

const UNREACHABLE = [
  /fetch failed/i,
  /econnrefused/i,
  /econnreset/i,
  /socket hang ?up/i,
  /network ?error/i,
  /failed to fetch/i,
  /11434/,
];
const MODEL_MISSING = [
  /model ['"]?[\w.:/-]+['"]? not found/i,
  /model not found/i,
  /pull the model/i,
  /try pulling it/i,
  /no such model/i,
];

export function classifyOllamaError(err: unknown): OllamaErrorKind {
  if (err instanceof OllamaCallError) return err.kind;
  const text = [
    err instanceof Error ? err.message : String(err),
    err instanceof Error && err.cause instanceof Error ? err.cause.message : '',
    err instanceof Error && err.cause && typeof err.cause === 'object' && 'code' in err.cause
      ? String((err.cause as { code: unknown }).code)
      : '',
  ].join(' ');
  if (MODEL_MISSING.some((p) => p.test(text))) return 'model-missing';
  if (UNREACHABLE.some((p) => p.test(text))) return 'unreachable';
  return 'other';
}

export type OllamaCallOptions = {
  lane: OllamaLane;
  timeoutMs: number;
  // The caller's own cancellation: a closed request, an aborted job.
  signal?: AbortSignal;
};

type Waiter = {
  lane: OllamaLane;
  grant: () => void;
};

export type OllamaGate = {
  run<T>(opts: OllamaCallOptions, fn: (signal: AbortSignal) => Promise<T>): Promise<T>;
  stream<T>(
    opts: OllamaCallOptions,
    make: (signal: AbortSignal) => AsyncIterable<T> | Promise<AsyncIterable<T>>,
  ): AsyncIterable<T>;
  stats(): { running: number; waiting: number; limit: number };
};

export function createOllamaGate({ limit }: { limit: number }): OllamaGate {
  let running = 0;
  const waiting: Waiter[] = [];
  // Set while code runs on a slot this gate granted. A call made in that
  // context — a chat tool embedding its query while the chat stream holds
  // the slot — runs on the same slot instead of queueing behind it: with one
  // slot, queueing waited forever and wedged every later call.
  const holding = new AsyncLocalStorage<true>();

  function next(): void {
    while (running < limit && waiting.length > 0) {
      const i = waiting.findIndex((w) => w.lane === 'interactive');
      const [w] = waiting.splice(i === -1 ? 0 : i, 1);
      running += 1;
      w.grant();
    }
  }

  function release(): void {
    running -= 1;
    next();
  }

  // Resolves once the caller holds a slot; rejects (without taking one) if
  // the caller's signal aborts first.
  function acquire(lane: OllamaLane, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(aborted(signal));
    if (running < limit && waiting.length === 0) {
      running += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        lane,
        grant: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        const i = waiting.indexOf(waiter);
        if (i !== -1) waiting.splice(i, 1);
        reject(aborted(signal));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      waiting.push(waiter);
      next();
    });
  }

  function callSignal(opts: OllamaCallOptions): AbortSignal {
    const timeout = AbortSignal.timeout(opts.timeoutMs);
    return opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  }

  function toCallError(err: unknown, signal: AbortSignal, opts: OllamaCallOptions): OllamaCallError {
    if (err instanceof OllamaCallError) return err;
    if (signal.aborted) {
      if (opts.signal?.aborted) return aborted(opts.signal, err);
      return new OllamaCallError(
        'timeout',
        `Ollama did not answer within ${Math.round(opts.timeoutMs / 1000)}s`,
        { cause: err },
      );
    }
    const message = err instanceof Error ? err.message : String(err);
    return new OllamaCallError(classifyOllamaError(err), message, { cause: err });
  }

  return {
    async run(opts, fn) {
      const reentrant = holding.getStore() === true;
      if (!reentrant) await acquire(opts.lane, opts.signal);
      const signal = callSignal(opts);
      try {
        return await holding.run(true, () => fn(signal));
      } catch (err) {
        throw toCallError(err, signal, opts);
      } finally {
        if (!reentrant) release();
      }
    },

    stream<T>(
      opts: OllamaCallOptions,
      make: (signal: AbortSignal) => AsyncIterable<T> | Promise<AsyncIterable<T>>,
    ): AsyncIterable<T> {
      return {
        async *[Symbol.asyncIterator]() {
          const reentrant = holding.getStore() === true;
          if (!reentrant) await acquire(opts.lane, opts.signal);
          const signal = callSignal(opts);
          let inner: AsyncIterator<T> | undefined;
          let finished = false;
          try {
            const iterable = await holding.run(true, () => make(signal));
            inner = iterable[Symbol.asyncIterator]();
            // Each step runs in the held context, so whatever the stream
            // does between chunks (tool calls) is seen as holding the slot.
            for (;;) {
              const step = await holding.run(true, () => inner!.next());
              if (step.done) {
                finished = true;
                return;
              }
              yield step.value;
            }
          } catch (err) {
            finished = true;
            throw toCallError(err, signal, opts);
          } finally {
            // The consumer stopped early: close the inner stream, as yield*
            // would have.
            if (!finished) await inner?.return?.().catch(() => undefined);
            if (!reentrant) release();
          }
        },
      };
    },

    stats() {
      return { running, waiting: waiting.length, limit };
    },
  };
}

function aborted(signal?: AbortSignal, cause?: unknown): OllamaCallError {
  const reason = signal?.reason instanceof Error ? signal.reason.message : 'aborted';
  return new OllamaCallError('aborted', `Ollama call cancelled: ${reason}`, {
    cause: cause ?? signal?.reason,
  });
}

// A fetch that also aborts when `signal` does, keeping any signal the
// caller (the ollama client) passed itself.
export function withSignal(base: typeof fetch, signal: AbortSignal): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const own = init?.signal;
    return base(input, {
      ...init,
      signal: own ? AbortSignal.any([own, signal]) : signal,
    });
  }) as typeof fetch;
}

// ---------------------------------------------------------------------------
// The process-wide gate. On `globalThis` so a dev hot reload of this module
// doesn't open a second gate beside calls still running in the first.

const GATE_KEY = Symbol.for('yt-kb.ollama-gate');
type GateHolder = { [GATE_KEY]?: OllamaGate };

export function ollamaGate(): OllamaGate {
  const holder = globalThis as GateHolder;
  holder[GATE_KEY] ??= createOllamaGate({ limit: OLLAMA_PARALLEL });
  return holder[GATE_KEY];
}

export function runOllama<T>(
  opts: OllamaCallOptions,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return ollamaGate().run(opts, fn);
}

export function streamOllama<T>(
  opts: OllamaCallOptions,
  make: (signal: AbortSignal) => AsyncIterable<T> | Promise<AsyncIterable<T>>,
): AsyncIterable<T> {
  return ollamaGate().stream(opts, make);
}

// A chat adapter whose HTTP requests carry `signal`. Cheap to build per call:
// the ollama client is a thin wrapper around fetch.
export function ollamaChatAdapter<TModel extends string>(
  model: TModel,
  signal: AbortSignal,
): OllamaTextAdapter<TModel> {
  const client = new Ollama({ host: OLLAMA_HOST, fetch: withSignal(fetch, signal) });
  // createOllamaChat types its second argument as a host or config, but
  // passes it to OllamaTextAdapter's constructor, which also takes a ready
  // `ollama` client (the 'chat' in … branch). Going through the factory keeps
  // the tests that stub `createOllamaChat` working.
  return createOllamaChat(model, client as never);
}

// POST to Ollama's native API with the call's signal, throwing on a non-2xx
// answer with Ollama's own error text (which names a missing model).
export async function ollamaPost<T>(
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<T> {
  const res = await fetch(`${OLLAMA_HOST}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Ollama ${path} error ${res.status}: ${errText.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

// A chat-adapter call through the gate: one slot, the lane's default timeout
// unless given, and an adapter bound to the call's signal. Callers that
// retry wrap this (withRetry(() => ollamaCall(...))), so each attempt waits
// its turn instead of holding a slot through the backoff.
export function ollamaCall<T, TModel extends string>(
  model: TModel,
  opts: { lane: OllamaLane; timeoutMs?: number; signal?: AbortSignal },
  fn: (adapter: OllamaTextAdapter<TModel>) => Promise<T>,
): Promise<T> {
  return runOllama(
    {
      lane: opts.lane,
      timeoutMs:
        opts.timeoutMs ??
        (opts.lane === 'interactive' ? OLLAMA_TIMEOUTS.interactive : OLLAMA_TIMEOUTS.job),
      signal: opts.signal,
    },
    (signal) => fn(ollamaChatAdapter(model, signal)),
  );
}

// A streamed chat through the gate: the slot is held until the stream ends
// or the consumer stops reading. Pass the request's signal so a closed tab
// cancels the Ollama request too.
export function ollamaStream<T, TModel extends string>(
  model: TModel,
  opts: { lane?: OllamaLane; timeoutMs?: number; signal?: AbortSignal },
  make: (adapter: OllamaTextAdapter<TModel>) => AsyncIterable<T>,
): AsyncIterable<T> {
  return streamOllama(
    {
      lane: opts.lane ?? 'interactive',
      timeoutMs: opts.timeoutMs ?? OLLAMA_TIMEOUTS.stream,
      signal: opts.signal,
    },
    (signal) => make(ollamaChatAdapter(model, signal)),
  );
}

// The text of a chat run, from its event stream. Use this instead of
// chat({ stream: false }): in @tanstack/ai 0.47 that collects text deltas
// and ignores RUN_ERROR, so a failed call (Ollama down, model missing,
// aborted) resolves '' and reads as an empty answer. This throws the run's
// error, which ollamaCall then classifies.
export async function collectText(
  stream: AsyncIterable<{ type: string; delta?: unknown; message?: unknown; error?: unknown }>,
): Promise<string> {
  let text = '';
  for await (const chunk of stream) {
    if (chunk.type === 'TEXT_MESSAGE_CONTENT' && typeof chunk.delta === 'string') {
      text += chunk.delta;
    } else if (chunk.type === 'RUN_ERROR') {
      const nested =
        chunk.error && typeof chunk.error === 'object' && 'message' in chunk.error
          ? String((chunk.error as { message: unknown }).message)
          : '';
      throw new Error(String(chunk.message ?? '') || nested || 'Ollama run failed');
    }
  }
  return text;
}
