import { describe, expect, it, vi } from 'vitest';
import {
  classifyOllamaError,
  collectText,
  createOllamaGate,
  OllamaCallError,
  withSignal,
} from './ollama';

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('createOllamaGate — run', () => {
  it('never runs more calls at once than its limit', async () => {
    const gate = createOllamaGate({ limit: 2 });
    let running = 0;
    let peak = 0;
    const holds = Array.from({ length: 5 }, () => deferred());
    const calls = holds.map((hold) =>
      gate.run({ lane: 'background', timeoutMs: 10_000 }, async () => {
        running += 1;
        peak = Math.max(peak, running);
        await hold.promise;
        running -= 1;
      }),
    );
    await tick();
    expect(running).toBe(2);
    for (const hold of holds) {
      hold.resolve();
      await tick();
    }
    await Promise.all(calls);
    expect(peak).toBe(2);
  });

  it('serves a waiting interactive call before an earlier background one', async () => {
    const gate = createOllamaGate({ limit: 1 });
    const order: string[] = [];
    const first = deferred();
    const busy = gate.run({ lane: 'background', timeoutMs: 10_000 }, () => first.promise);
    const bg = gate.run({ lane: 'background', timeoutMs: 10_000 }, async () => {
      order.push('background');
    });
    const chat = gate.run({ lane: 'interactive', timeoutMs: 10_000 }, async () => {
      order.push('interactive');
    });
    await tick();
    first.resolve();
    await Promise.all([busy, bg, chat]);
    expect(order).toEqual(['interactive', 'background']);
  });

  it('frees the slot when the call throws', async () => {
    const gate = createOllamaGate({ limit: 1 });
    await expect(
      gate.run({ lane: 'background', timeoutMs: 10_000 }, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await expect(
      gate.run({ lane: 'background', timeoutMs: 10_000 }, async () => 'next'),
    ).resolves.toBe('next');
  });

  it('aborts the call after its timeout and reports kind timeout', async () => {
    const gate = createOllamaGate({ limit: 1 });
    let seen: AbortSignal | undefined;
    const call = gate.run({ lane: 'background', timeoutMs: 20 }, (signal) => {
      seen = signal;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    });
    const err = await call.catch((e) => e);
    expect(err).toBeInstanceOf(OllamaCallError);
    expect((err as OllamaCallError).kind).toBe('timeout');
    expect(seen?.aborted).toBe(true);
    await expect(
      gate.run({ lane: 'background', timeoutMs: 1_000 }, async () => 'free'),
    ).resolves.toBe('free');
  });

  it('starts the timeout only once the call holds a slot', async () => {
    const gate = createOllamaGate({ limit: 1 });
    const first = deferred();
    const busy = gate.run({ lane: 'background', timeoutMs: 10_000 }, () => first.promise);
    const waiting = gate.run({ lane: 'background', timeoutMs: 30 }, async () => 'ran');
    await new Promise((r) => setTimeout(r, 60));
    first.resolve();
    await busy;
    await expect(waiting).resolves.toBe('ran');
  });

  it('gives up waiting when the caller aborts, without taking a slot', async () => {
    const gate = createOllamaGate({ limit: 1 });
    const first = deferred();
    const busy = gate.run({ lane: 'background', timeoutMs: 10_000 }, () => first.promise);
    const parent = new AbortController();
    const fn = vi.fn(async () => 'never');
    const waiting = gate.run(
      { lane: 'interactive', timeoutMs: 10_000, signal: parent.signal },
      fn,
    );
    parent.abort();
    const err = await waiting.catch((e) => e);
    expect((err as OllamaCallError).kind).toBe('aborted');
    expect(fn).not.toHaveBeenCalled();
    first.resolve();
    await busy;
    expect(gate.stats()).toEqual({ running: 0, waiting: 0, limit: 1 });
  });

  it('classifies what the call throws', async () => {
    const gate = createOllamaGate({ limit: 1 });
    const err = await gate
      .run({ lane: 'background', timeoutMs: 1_000 }, async () => {
        throw new TypeError('fetch failed');
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(OllamaCallError);
    expect((err as OllamaCallError).kind).toBe('unreachable');
  });
});

describe('createOllamaGate — stream', () => {
  async function* tokens(hold: Promise<void>) {
    yield 'a';
    await hold;
    yield 'b';
  }

  it('holds the slot until the stream ends', async () => {
    const gate = createOllamaGate({ limit: 1 });
    const hold = deferred();
    const stream = gate.stream({ lane: 'interactive', timeoutMs: 10_000 }, () =>
      tokens(hold.promise),
    );
    const it = stream[Symbol.asyncIterator]();
    expect((await it.next()).value).toBe('a');
    expect(gate.stats().running).toBe(1);
    hold.resolve();
    expect((await it.next()).value).toBe('b');
    expect((await it.next()).done).toBe(true);
    expect(gate.stats().running).toBe(0);
  });

  it('frees the slot when the consumer stops early', async () => {
    const gate = createOllamaGate({ limit: 1 });
    const stream = gate.stream({ lane: 'interactive', timeoutMs: 10_000 }, () =>
      tokens(new Promise(() => {})),
    );
    for await (const t of stream) {
      expect(t).toBe('a');
      break;
    }
    expect(gate.stats().running).toBe(0);
  });
});

describe('classifyOllamaError', () => {
  it.each([
    [new TypeError('fetch failed'), 'unreachable'],
    [new Error('connect ECONNREFUSED 127.0.0.1:11434'), 'unreachable'],
    [new Error('model "gemma4-kb:latest" not found, try pulling it first'), 'model-missing'],
    [new Error('something else'), 'other'],
  ])('%s → %s', (err, kind) => {
    expect(classifyOllamaError(err)).toBe(kind);
  });

  it('keeps the kind of an error it already classified', () => {
    expect(classifyOllamaError(new OllamaCallError('timeout', 'x'))).toBe('timeout');
  });
});

describe('withSignal', () => {
  it('aborts the request when the gate signal fires, keeping the client’s own signal', async () => {
    const gateCtl = new AbortController();
    const clientCtl = new AbortController();
    let passed: AbortSignal | undefined;
    const base = vi.fn(async (_url: string, init?: RequestInit) => {
      passed = init?.signal ?? undefined;
      return new Response('{}');
    });
    const wrapped = withSignal(base as unknown as typeof fetch, gateCtl.signal);
    await wrapped('http://ollama/api/chat', { method: 'POST', signal: clientCtl.signal });
    expect(passed?.aborted).toBe(false);
    gateCtl.abort();
    expect(passed?.aborted).toBe(true);

    const clientOnly = new AbortController();
    await wrapped('http://ollama/api/chat', { signal: clientOnly.signal });
    clientOnly.abort();
    expect(passed?.aborted).toBe(true);
  });
});

describe('collectText', () => {
  async function* events(list: Array<{ type: string } & Record<string, unknown>>) {
    for (const e of list) yield e;
  }

  it('joins the text deltas of a finished run', async () => {
    await expect(
      collectText(
        events([
          { type: 'RUN_STARTED' },
          { type: 'TEXT_MESSAGE_CONTENT', delta: 'po' },
          { type: 'TEXT_MESSAGE_CONTENT', delta: 'ng' },
          { type: 'RUN_FINISHED' },
        ]),
      ),
    ).resolves.toBe('pong');
  });

  // @tanstack/ai 0.47's chat({ stream: false }) drops RUN_ERROR and
  // resolves '' — an unreachable Ollama read as an empty answer.
  it('throws the run error instead of returning what came before it', async () => {
    const err = await collectText(
      events([
        { type: 'TEXT_MESSAGE_CONTENT', delta: 'partial' },
        { type: 'RUN_ERROR', message: "model 'x' not found", error: { message: "model 'x' not found" } },
      ]),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(classifyOllamaError(err)).toBe('model-missing');
  });
});

// A chat stream holds its slot for the whole agent loop, tools included. On
// /api/ask the search_library tool embeds its query through the gate — with
// one slot, that waited forever for the stream's own slot, and every later
// Ollama call in the process queued behind it until restart.
describe('createOllamaGate — re-entrant calls', () => {
  const within = <T>(p: Promise<T>, ms = 1000) =>
    Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('deadlocked')), ms))]);

  it('a call made inside a held stream runs on its slot', async () => {
    const gate = createOllamaGate({ limit: 1 });
    async function* chatWithTool() {
      yield 'first chunk';
      const vec = await gate.run({ lane: 'interactive', timeoutMs: 1000 }, async () => [1, 2, 3]);
      yield `tool result ${vec.length}`;
    }
    const out: string[] = [];
    await within(
      (async () => {
        for await (const c of gate.stream({ lane: 'interactive', timeoutMs: 5000 }, () => chatWithTool())) out.push(c);
      })(),
    );
    expect(out).toEqual(['first chunk', 'tool result 3']);
    expect(gate.stats()).toEqual({ running: 0, waiting: 0, limit: 1 });
  });

  it('a run nested in a run runs on the outer slot', async () => {
    const gate = createOllamaGate({ limit: 1 });
    const res = await within(
      gate.run({ lane: 'background', timeoutMs: 1000 }, () =>
        gate.run({ lane: 'background', timeoutMs: 1000 }, async () => 'inner'),
      ),
    );
    expect(res).toBe('inner');
    expect(gate.stats().running).toBe(0);
  });

  it('a caller outside the held call still waits for a slot', async () => {
    const gate = createOllamaGate({ limit: 1 });
    let finish!: () => void;
    const holder = gate.run({ lane: 'background', timeoutMs: 1000 }, () => new Promise<void>((r) => (finish = r)));
    await Promise.resolve();
    let outsiderRan = false;
    const outsider = gate.run({ lane: 'interactive', timeoutMs: 1000 }, async () => {
      outsiderRan = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(outsiderRan).toBe(false);
    expect(gate.stats()).toMatchObject({ running: 1, waiting: 1 });
    finish();
    await holder;
    await outsider;
    expect(outsiderRan).toBe(true);
  });

  it('stopping a stream early still closes the inner iterator and frees the slot', async () => {
    const gate = createOllamaGate({ limit: 1 });
    let closed = false;
    async function* inner() {
      try {
        yield 1;
        yield 2;
      } finally {
        closed = true;
      }
    }
    for await (const v of gate.stream({ lane: 'interactive', timeoutMs: 1000 }, () => inner())) {
      if (v === 1) break;
    }
    expect(closed).toBe(true);
    expect(gate.stats().running).toBe(0);
  });
});
