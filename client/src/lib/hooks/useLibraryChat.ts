// State + streaming hook for the library-wide chat panel. Lives outside
// any route so conversation survives navigation. Messages are persisted
// to localStorage (per-browser) — survives refresh but not cross-device.
//
// TanStack Query orchestrates the ask lifecycle (`useMutation`) so
// isPending / error / abort play nice with the rest of the app's
// data layer. Streaming text still lives in local React state because
// React Query's cache model isn't designed around partial stream
// deltas — the mutation gives us the control plane, we own the
// textual payload.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { friendlyOllamaError } from '#/lib/services/ollama-errors';

export type Citation = {
  index: number;
  videoDocumentId: string;
  youtubeVideoId: string;
  videoTitle: string | null;
  videoAuthor: string | null;
  videoThumbnailUrl: string | null;
  startSec: number;
  endSec: number;
  text: string;
};

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  status: 'pending' | 'streaming' | 'done' | 'error';
  error?: string;
};

type Persisted = {
  messages: ChatMessage[];
  isOpen: boolean;
};

/** A user-initiated abort, not a failure to report.
 *
 * Checking `abortRef.current?.signal.aborted` in `onError` could never work:
 * `cancel`, `clear` and the mutation's own `finally` all null the ref before
 * the error propagates, so the guard read `null?.signal.aborted` —
 * `undefined` — and an abort rendered as a raw DOM error string. Ask the
 * error what it is instead of asking a ref that has moved on. */
export function isAbortError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  if ((err as { name?: unknown }).name === 'AbortError') return true;
  const message = (err as { message?: unknown }).message;
  return typeof message === 'string' && /\bthe operation was aborted\b/i.test(message);
}

const STORAGE_KEY = 'ytkb:library-chat:v1';
const EMPTY_PERSISTED: Persisted = { messages: [], isOpen: false };

function loadPersisted(): Persisted {
  if (typeof window === 'undefined') return { messages: [], isOpen: false };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { messages: [], isOpen: false };
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    const messages = (parsed.messages ?? []).map((m) =>
      m.status === 'pending' || m.status === 'streaming'
        ? { ...m, status: 'error' as const, error: 'Interrupted by reload' }
        : m,
    );
    return { messages, isOpen: Boolean(parsed.isOpen) };
  } catch {
    return { messages: [], isOpen: false };
  }
}

function savePersisted(state: Persisted) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Quota or access error — ignore. Chat still works in memory.
  }
}

function newId(): string {
  return `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// The streamer: handles the SSE fetch + parsing + setState-side updates.
// Returned mutation resolves when the stream completes (or rejects on
// error/abort). The mutation's `isPending` mirrors "a question is in
// flight", which is what the UI cares about.
export async function streamAsk(
  question: string,
  handlers: {
    assistantId: string;
    setState: React.Dispatch<React.SetStateAction<Persisted>>;
    signal: AbortSignal;
  },
): Promise<void> {
  const { assistantId, setState, signal } = handlers;
  const res = await fetch('/api/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question }),
    signal,
  });
  if (!res.ok || !res.body) {
    // Pull the body so the upstream message survives — previously this
    // collapsed every non-OK response to "Request failed: 500", which
    // hid the actual cause (Ollama down, retrieval errored, etc).
    const text = await res.text().catch(() => '');
    throw new Error(text || `Request failed: ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let citations: Citation[] = [];

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const line = frame.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      let event: {
        type: string;
        citations?: Citation[];
        delta?: string;
        message?: string;
      };
      try {
        event = JSON.parse(payload);
      } catch {
        // Non-JSON frame; ignore.
        continue;
      }
      if (event.type === 'CITATIONS' && event.citations) {
        citations = event.citations;
        setState((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantId ? { ...m, citations } : m,
          ),
        }));
      } else if (event.type === 'TEXT_MESSAGE_CONTENT' && event.delta) {
        accumulated += event.delta;
        setState((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantId
              ? { ...m, content: accumulated, status: 'streaming' }
              : m,
          ),
        }));
      } else if (event.type === 'RUN_ERROR') {
        // @tanstack/ai emits a graceful RUN_ERROR frame (rather than just
        // dropping the connection) when the backend dies mid-stream — see
        // chat-stream.ts and task-10-report.md. This hand-rolled reader
        // previously had no case for it: the loop just fell through to the
        // next frame, the stream ended "normally", and the caller's
        // onError (the only place that calls friendlyOllamaError) never
        // ran. Throwing here rejects streamAsk's promise so `onError`
        // fires as designed.
        throw new Error(
          typeof event.message === 'string' ? event.message : 'AI run failed',
        );
      }
    }
  }

  setState((s) => ({
    ...s,
    messages: s.messages.map((m) =>
      m.id === assistantId
        ? { ...m, content: accumulated, citations, status: 'done' }
        : m,
    ),
  }));
}

export function useLibraryChat() {
  // First render = the server's render (empty, closed), so hydration
  // matches; the saved history is restored after mount. LibraryChat is in
  // the root layout, so reading storage during that render mismatched on
  // every page that had history.
  const [state, setState] = useState<Persisted>(EMPTY_PERSISTED);
  const [restored, setRestored] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setState(loadPersisted());
    setRestored(true);
  }, []);

  useEffect(() => {
    // Not before the restore, or the empty first render overwrites the
    // saved history. Not mid-answer: every token is a new state, and
    // serializing the whole history per token is wasted work. The question
    // is written while its answer is pending, and the answer when it
    // finishes; a reload mid-answer marks it interrupted (loadPersisted).
    if (!restored) return;
    if (state.messages.some((m) => m.status === 'streaming')) return;
    savePersisted(state);
  }, [state, restored]);

  const mutation = useMutation<
    void,
    Error,
    { question: string; assistantId: string }
  >({
    mutationFn: async ({ question, assistantId }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        await streamAsk(question, {
          assistantId,
          setState,
          signal: controller.signal,
        });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    onError: (err, { assistantId }) => {
      // Aborted by user — state already cleaned up by caller.
      if (isAbortError(err) || abortRef.current?.signal.aborted) return;
      const raw = err instanceof Error ? err.message : 'Ask failed';
      // Translate raw connection / model errors into a recovery hint.
      // Other failures pass through unchanged so we don't hide useful
      // error detail behind a generic message.
      const msg = friendlyOllamaError(raw);
      setState((s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === assistantId ? { ...m, status: 'error', error: msg } : m,
        ),
      }));
    },
  });

  const open = useCallback(() => {
    setState((s) => ({ ...s, isOpen: true }));
  }, []);
  const close = useCallback(() => {
    setState((s) => ({ ...s, isOpen: false }));
  }, []);
  const toggle = useCallback(() => {
    setState((s) => ({ ...s, isOpen: !s.isOpen }));
  }, []);

  const clear = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setState((s) => ({ ...s, messages: [] }));
  }, []);

  const ask = useCallback(
    (question: string) => {
      const trimmed = question.trim();
      if (!trimmed) return;

      const userMsg: ChatMessage = {
        id: newId(),
        role: 'user',
        content: trimmed,
        status: 'done',
      };
      const assistantId = newId();
      const assistantMsg: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        status: 'pending',
      };
      setState((s) => ({
        ...s,
        messages: [...s.messages, userMsg, assistantMsg],
      }));

      mutation.mutate({ question: trimmed, assistantId });
    },
    [mutation],
  );

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  return {
    messages: state.messages,
    isOpen: state.isOpen,
    open,
    close,
    toggle,
    clear,
    ask,
    cancel,
    isStreaming: mutation.isPending,
  };
}
