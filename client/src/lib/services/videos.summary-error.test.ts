import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markSummaryFailedService, resetPluginFieldSupport, updateVideoSummaryService } from './videos';

// strapi-plugin-yt-kb 0.2.0 stores why generation failed (Video.summaryError).
// Older plugins reject the unknown key with a 400, so the app retries the
// write without it: marking the row failed matters more than the reason.
const fetchMock = vi.fn();

beforeEach(() => {
  resetPluginFieldSupport();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sent = (n: number) => JSON.parse(String((fetchMock.mock.calls[n][1] as RequestInit).body)).data;
const invalidKey = (key: string) =>
  json(400, { data: null, error: { status: 400, name: 'ValidationError', message: `Invalid key ${key}` } });

describe('markSummaryFailedService', () => {
  it('stores the reason with the failed status', async () => {
    fetchMock.mockResolvedValue(json(200, { data: { documentId: 'd1' } }));
    await expect(markSummaryFailedService('d1', 'Ollama is not running')).resolves.toEqual({ success: true });
    expect(sent(0)).toEqual({ summaryStatus: 'failed', summaryError: 'Ollama is not running' });
  });

  it('still marks the row failed on a plugin that has no summaryError', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidKey('summaryError'))
      .mockResolvedValueOnce(json(200, { data: { documentId: 'd1' } }));
    await expect(markSummaryFailedService('d1', 'boom')).resolves.toEqual({ success: true });
    expect(sent(1)).toEqual({ summaryStatus: 'failed' });
  });

  it('does not retry a 400 about something else', async () => {
    fetchMock.mockResolvedValue(invalidKey('summaryStatus'));
    const res = await markSummaryFailedService('d1', 'boom');
    expect(res.success).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('updateVideoSummaryService', () => {
  it('clears the failure reason when it saves a summary', async () => {
    fetchMock.mockResolvedValue(json(200, { data: { documentId: 'd1' } }));
    await updateVideoSummaryService({ documentId: 'd1' } as never);
    expect(sent(0)).toMatchObject({ summaryStatus: 'generated', summaryError: null });
  });
});

describe('against a plugin without summaryError', () => {
  // updateVideoSummaryService always sends summaryError: null, so without
  // memory every save against an older plugin made a rejected PUT first —
  // the whole summary payload twice, and an error in the log each time.
  it('drops the field from later writes once Strapi has rejected it', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidKey('summaryError'))
      .mockResolvedValue(json(200, { data: { documentId: 'd1' } }));
    await updateVideoSummaryService({ documentId: 'd1' } as never);
    await updateVideoSummaryService({ documentId: 'd2' } as never);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sent(2)).not.toHaveProperty('summaryError');
  });
});
