import { beforeEach, describe, expect, it, vi } from 'vitest';

// generateVideoSummary says how a run failed (generation-outcome.ts), so a
// caller can tell Strapi or Ollama being down from a problem with the video.

const services = vi.hoisted(() => ({
  fetchVideoByVideoIdService: vi.fn(),
  fetchVideoByVideoIdForServerWithStatusService: vi.fn(),
  markSummaryFailedService: vi.fn(),
  updateVideoSummaryService: vi.fn(),
  linkVideoToTranscriptService: vi.fn(),
  fetchTranscriptByVideoIdService: vi.fn(),
  requestTranscriptFetchService: vi.fn(),
}));

vi.mock('./videos', () => ({ ...services, computeFinalScore: () => null }));
vi.mock('@tanstack/ai', () => ({ chat: vi.fn() }));

import { chat } from '@tanstack/ai';
import { generateVideoSummary } from './learning';
import { topicSegments } from './__fixtures__/ten-topics';

const video = { documentId: 'doc-1', youtubeVideoId: 'abc123', summaryStatus: 'pending' };
const storedTranscript = {
  documentId: 'transcript-1',
  youtubeVideoId: 'abc123',
  rawSegments: topicSegments,
  durationSec: 600,
};

beforeEach(() => {
  for (const fn of Object.values(services)) fn.mockReset();
  vi.mocked(chat).mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  services.markSummaryFailedService.mockResolvedValue({ success: true });
  services.linkVideoToTranscriptService.mockResolvedValue({ success: true });
  services.fetchVideoByVideoIdForServerWithStatusService.mockResolvedValue({
    video: { ...video, transcript: storedTranscript },
    error: null,
  });
});

describe('generateVideoSummary failure kinds', () => {
  it('Strapi down while looking up the row → backend-unreachable, not "row not found"', async () => {
    services.fetchVideoByVideoIdForServerWithStatusService.mockResolvedValue({
      video: null,
      error: 'Backend unreachable',
    });
    const res = await generateVideoSummary('abc123');
    expect(res).toMatchObject({ success: false, kind: 'backend-unreachable' });
  });

  it('no row → not-found', async () => {
    services.fetchVideoByVideoIdForServerWithStatusService.mockResolvedValue({ video: null, error: null });
    const res = await generateVideoSummary('abc123');
    expect(res).toMatchObject({ success: false, kind: 'not-found' });
  });

  it('no captions → transcript, with the plugin’s reason, and the row marked failed', async () => {
    services.fetchVideoByVideoIdForServerWithStatusService.mockResolvedValue({ video, error: null });
    services.fetchTranscriptByVideoIdService.mockResolvedValue(null);
    services.requestTranscriptFetchService.mockResolvedValue({
      success: false,
      error: 'No captions available for this video',
      status: 404,
      reason: 'no_captions',
    });
    const res = await generateVideoSummary('abc123');
    expect(res).toMatchObject({ success: false, kind: 'transcript', transcriptReason: 'no_captions' });
    // The reason goes on the row too, so it outlives the app's in-memory record.
    expect(services.markSummaryFailedService).toHaveBeenCalledWith(video.documentId, res.success ? '' : res.error);
  });

  it('Ollama down → ollama-unreachable', async () => {
    vi.mocked(chat).mockImplementation(() => {
      throw new TypeError('fetch failed');
    });
    const res = await generateVideoSummary('abc123', { mode: 'single' });
    expect(res).toMatchObject({ success: false, kind: 'ollama-unreachable' });
    expect(services.markSummaryFailedService).toHaveBeenCalledWith(video.documentId, res.success ? '' : res.error);
  });

  it('model missing → model-missing', async () => {
    vi.mocked(chat).mockImplementation((async function* () {
      yield { type: 'RUN_ERROR', message: "model 'gemma4-kb:latest' not found" };
    }) as never);
    const res = await generateVideoSummary('abc123', { mode: 'mapreduce' });
    expect(res).toMatchObject({ success: false, kind: 'model-missing' });
  });

  it.each([
    [0, 'backend-unreachable'],
    [400, 'save-failed'],
  ])('save answered %i → %s', async (status, kind) => {
    vi.mocked(chat).mockResolvedValue({
      title: 'Ten topics',
      description: 'd',
      overview: 'o',
      watchVerdict: 'worth_it',
      verdictSummary: 'v',
      verdictReason: 'r',
      valueScore: 70,
      keyTakeaways: [{ text: 'k' }],
      sections: [{ heading: 'h', body: 'b' }],
      actionSteps: [],
    } as never);
    services.updateVideoSummaryService.mockResolvedValue({ success: false, error: 'nope', status });
    const res = await generateVideoSummary('abc123', { mode: 'single' });
    expect(res).toMatchObject({ success: false, kind });
  });
});
