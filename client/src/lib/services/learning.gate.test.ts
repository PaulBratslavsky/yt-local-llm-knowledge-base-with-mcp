import { beforeEach, describe, expect, it, vi } from 'vitest';

// Generation's Ollama calls go through the gate (lib/ai/ollama.ts): in the
// background lane, with the job timeout, one slot per call.

vi.mock('@tanstack/ai', () => ({ chat: vi.fn() }));
vi.mock('./videos', () => ({
  fetchVideoByVideoIdService: vi.fn(),
  markSummaryFailedService: vi.fn(),
  updateVideoSummaryService: vi.fn(),
  createTranscriptService: vi.fn(),
  linkVideoToTranscriptService: vi.fn(),
  fetchTranscriptByVideoIdService: vi.fn(),
  computeFinalScore: () => null,
}));

import { chat } from '@tanstack/ai';
import { OLLAMA_TIMEOUTS, ollamaGate } from '#/lib/ai/ollama';
import { buildSummaryDraft, type GenerationInputs } from './learning';
import { prepareSegmentedTranscript } from './transcript';
import { topicDurationSec, topicSegments } from './__fixtures__/ten-topics';

function makeInputs(): GenerationInputs {
  const prepared = prepareSegmentedTranscript(topicSegments);
  const transcript = {
    videoId: 'gate01',
    transcript: prepared.cleanedText,
    segments: topicSegments,
    durationSec: topicDurationSec,
    prepared,
  } as unknown as GenerationInputs['cleaned'];
  return {
    video: { documentId: 'doc-g', youtubeVideoId: 'gate01', summaryStatus: 'pending' } as unknown as GenerationInputs['video'],
    raw: { ...transcript, prepared: null } as GenerationInputs['raw'],
    cleaned: transcript,
    prepared,
    meta: { title: 'Ten topics', author: 'A channel' } as GenerationInputs['meta'],
  };
}

// Spy on the process-wide gate itself: whatever helper a service uses, a
// call that reaches Ollama passes through gate.run.
const gateRun = vi.spyOn(ollamaGate(), 'run');

beforeEach(() => {
  vi.mocked(chat).mockReset();
  gateRun.mockClear();
});

describe('generation through the Ollama gate', () => {
  it('runs the single-pass call in the background lane with the job timeout', async () => {
    vi.mocked(chat).mockRejectedValue(new Error('model said no'));
    const res = await buildSummaryDraft(makeInputs(), 'single');
    expect(res.success).toBe(false);
    const calls = gateRun.mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    for (const [opts] of calls) {
      expect(opts.lane).toBe('background');
      expect(opts.timeoutMs).toBe(OLLAMA_TIMEOUTS.job);
    }
  });

  it('runs every map call through the gate and stops at the first failed window', async () => {
    vi.mocked(chat).mockImplementation(() => {
      throw new TypeError('fetch failed');
    });
    const res = await buildSummaryDraft(makeInputs(), 'mapreduce');
    expect(res.success).toBe(false);
    // One window, tried twice (withRetry), and nothing after it.
    expect(vi.mocked(chat).mock.calls.length).toBe(2);
    expect(gateRun.mock.calls.length).toBe(2);
  });

  it('reports an unreachable Ollama in the failure message', async () => {
    vi.mocked(chat).mockRejectedValue(new TypeError('fetch failed'));
    const res = await buildSummaryDraft(makeInputs(), 'single');
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toMatch(/fetch failed/);
  });

  // chat({ stream: false }) used to turn a run error into '' — a map window
  // with an unreachable model became an empty note and the job went on.
  it('fails the job when Ollama reports a run error, instead of reading it as empty text', async () => {
    vi.mocked(chat).mockImplementation((async function* () {
      yield { type: 'RUN_ERROR', message: "model 'gemma4-kb:latest' not found" };
    }) as never);
    const res = await buildSummaryDraft(makeInputs(), 'mapreduce');
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toMatch(/not found/);
  });
});
