// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useLibraryChat } from './useLibraryChat';

const STORAGE_KEY = 'ytkb:library-chat:v1';
const saved = {
  messages: [
    { id: 'u1', role: 'user', content: 'what about kubernetes?', status: 'done' },
    { id: 'a1', role: 'assistant', content: 'Three videos cover it.', status: 'done' },
  ],
  isOpen: true,
};

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// LibraryChat is mounted in the root layout, so this hook renders on every
// page. Reading localStorage while computing the first render made the
// browser's first render differ from the server's (empty, closed) whenever
// history was saved: a hydration mismatch on every page.
describe('useLibraryChat — persisted history', () => {
  it('renders the server state first, then restores the saved history', async () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    const firstRenders: Array<{ count: number; isOpen: boolean }> = [];

    const { result } = renderHook(
      () => {
        const chat = useLibraryChat();
        firstRenders.push({ count: chat.messages.length, isOpen: chat.isOpen });
        return chat;
      },
      { wrapper },
    );

    expect(firstRenders[0]).toEqual({ count: 0, isOpen: false });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(result.current.isOpen).toBe(true);
  });

  it('does not overwrite the saved history with the empty first render', async () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    const { result } = renderHook(() => useLibraryChat(), { wrapper });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    expect(stored.messages).toHaveLength(2);
  });

  // The whole history was serialized to localStorage on every token.
  it('writes the history when an answer finishes, not on every streamed token', async () => {
    const encoder = new TextEncoder();
    const tokens = ['one ', 'two ', 'three ', 'four ', 'five'];
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          // One token per macrotask, as a real stream arrives — otherwise
          // React batches them all into one render and one write.
          async start(controller) {
            for (const t of tokens) {
              await new Promise((r) => setTimeout(r, 5));
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ type: 'TEXT_MESSAGE_CONTENT', delta: t })}\n\n`),
              );
            }
            controller.close();
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );
    const { result } = renderHook(() => useLibraryChat(), { wrapper });
    await waitFor(() => expect(result.current.isOpen).toBe(false));
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    act(() => result.current.ask('list my kubernetes videos'));
    await waitFor(() =>
      expect(result.current.messages.at(-1)).toMatchObject({ status: 'done', content: 'one two three four five' }),
    );

    // The question (pending answer) and the finished answer; no per-token writes.
    expect(setItem.mock.calls.length).toBeLessThanOrEqual(2);
    const last = JSON.parse(String(setItem.mock.calls.at(-1)?.[1]));
    expect(last.messages.at(-1)).toMatchObject({ status: 'done', content: 'one two three four five' });
  });
});
