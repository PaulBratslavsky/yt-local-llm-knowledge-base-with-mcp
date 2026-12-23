import { describe, expect, it, vi } from 'vitest';
import { relatedVideosTool } from './related-videos';

// Two vectors can be compared only if the same model and text-builder made
// them. The tool used to check both the target and its neighbours against
// the *host's* environment (OLLAMA_EMBEDDING_MODEL / EMBEDDING_VERSION),
// which a hosted Strapi doesn't set the way the app does: every vector read
// as stale, or a mixed library compared vectors from different spaces.

type Row = {
  documentId: string;
  youtubeVideoId: string;
  videoTitle: string;
  videoAuthor: string;
  summaryStatus: string;
  summaryEmbedding: number[] | null;
  embeddingModel: string | null;
  embeddingVersion: number | null;
};

const row = (id: string, vec: number[] | null, model = 'mxbai-embed-large', version = 7): Row => ({
  documentId: `doc-${id}`,
  youtubeVideoId: id,
  videoTitle: `Video ${id}`,
  videoAuthor: 'A',
  summaryStatus: 'generated',
  summaryEmbedding: vec,
  embeddingModel: model,
  embeddingVersion: version,
});

function fakeStrapi(target: Row | null, all: Row[]) {
  const video = {
    findFirst: vi.fn(async () => target),
    findOne: vi.fn(async () => null),
    findMany: vi.fn(async () => all),
  };
  return { documents: vi.fn(() => video) } as never;
}

const run = (strapi: never, args: Record<string, unknown>) =>
  relatedVideosTool.execute(relatedVideosTool.schema.parse(args), { strapi }) as Promise<any>;

describe('relatedVideos', () => {
  it('ranks neighbours made by the same model and version as the target, whatever the host env says', async () => {
    const target = row('t', [1, 0]);
    const res = await run(
      fakeStrapi(target, [target, row('near', [0.9, 0.1]), row('far', [0.6, 0.8])]),
      { videoId: 't', minScore: 0 },
    );
    expect(res.error).toBeUndefined();
    expect(res.results.map((r: { youtubeVideoId: string }) => r.youtubeVideoId)).toEqual(['near', 'far']);
  });

  it('leaves out neighbours from another model or version', async () => {
    const target = row('t', [1, 0]);
    const res = await run(
      fakeStrapi(target, [
        target,
        row('same', [0.9, 0.1]),
        row('other-model', [1, 0], 'nomic-embed-text', 7),
        row('other-version', [1, 0], 'mxbai-embed-large', 6),
      ]),
      { videoId: 't', minScore: 0 },
    );
    expect(res.results.map((r: { youtubeVideoId: string }) => r.youtubeVideoId)).toEqual(['same']);
  });

  it('still refuses a target with no embedding', async () => {
    const res = await run(fakeStrapi(row('t', null), []), { videoId: 't' });
    expect(res.error).toMatch(/no embedding/i);
  });
});
