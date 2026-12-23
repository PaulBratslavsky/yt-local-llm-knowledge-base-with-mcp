import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchVideoFieldsByVideoIdService, VIDEO_FIELD_SETS } from './videos';

// Internal single-video reads that need a handful of fields name them, so a
// status check or a regenerate doesn't pull the transcript, the stored
// BM25 index and both embeddings (several MB on a long video).
const fetchMock = vi.fn();

beforeEach(() => {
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
const query = () => decodeURIComponent(String(fetchMock.mock.calls[0][0]));
const fields = () =>
  [...new URL(String(fetchMock.mock.calls[0][0])).searchParams.entries()]
    .filter(([k]) => /^fields\[\d+\]$/.test(k))
    .map(([, v]) => v);

describe('fetchVideoFieldsByVideoIdService', () => {
  it('ref asks for identity and status only, with nothing populated', async () => {
    fetchMock.mockResolvedValue(json(200, { data: [{ documentId: 'd1', youtubeVideoId: 'abc', summaryStatus: 'failed' }] }));
    const row = await fetchVideoFieldsByVideoIdService('abc', 'ref');
    expect(row).toEqual({ documentId: 'd1', youtubeVideoId: 'abc', summaryStatus: 'failed' });
    expect(fields().sort()).toEqual([...VIDEO_FIELD_SETS.ref].sort());
    expect(query()).not.toContain('populate');
    expect(query()).toContain('filters[youtubeVideoId][$eq]=abc');
  });

  it('embedding asks for the vector and its stamps, not the transcript or index', async () => {
    fetchMock.mockResolvedValue(json(200, { data: [] }));
    await expect(fetchVideoFieldsByVideoIdService('abc', 'embedding')).resolves.toBeNull();
    expect(fields()).toEqual(expect.arrayContaining(['summaryEmbedding', 'embeddingModel', 'embeddingVersion']));
    for (const heavy of ['transcriptSegments', 'passageEmbeddings', 'transcript']) {
      expect(fields()).not.toContain(heavy);
    }
  });

  it('returns null when Strapi fails, like the full-row read', async () => {
    fetchMock.mockResolvedValue(json(500, { error: { message: 'boom' } }));
    await expect(fetchVideoFieldsByVideoIdService('abc', 'ref')).resolves.toBeNull();
  });
});
