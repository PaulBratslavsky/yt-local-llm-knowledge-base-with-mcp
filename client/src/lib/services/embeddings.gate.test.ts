import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#/lib/ai/ollama', async (importOriginal) => {
  const real = await importOriginal<typeof import('#/lib/ai/ollama')>();
  return { ...real, runOllama: vi.fn(real.runOllama) };
});

import { OllamaCallError, runOllama } from '#/lib/ai/ollama';
import { embedText } from './embeddings';

// Embeddings go through the Ollama gate: bounded, abortable, classified.
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.mocked(runOllama).mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('embedText through the gate', () => {
  it('sends the call signal with the request', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ embedding: [1, 2] })));
    await embedText('hello', 'document');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('runs a query embedding in the interactive lane and a document in the background lane', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ embedding: [1] })));
    await embedText('q', 'query');
    await embedText('d', 'document');
    const lanes = vi.mocked(runOllama).mock.calls.map(([opts]) => opts.lane);
    expect(lanes).toEqual(['interactive', 'background']);
  });

  it('reports an unreachable Ollama as a classified error', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const err = await embedText('hello').catch((e) => e);
    expect(err).toBeInstanceOf(OllamaCallError);
    expect((err as OllamaCallError).kind).toBe('unreachable');
  });

  it('passes the caller’s signal through', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const err = await embedText('hello', 'document', { signal: ctl.signal }).catch((e) => e);
    expect((err as OllamaCallError).kind).toBe('aborted');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
