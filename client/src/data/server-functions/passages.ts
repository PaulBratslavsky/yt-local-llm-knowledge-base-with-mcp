import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
fetchTranscriptByVideoIdService,
listAllVideosForEmbeddingService,updateVideoPassagesService
} from '#/lib/services/videos';
import {
capPerVideo,
flattenPassages,
rankPassages
} from '#/lib/services/retrieval';
import {
computePassageIndex,embedText,passageStatus,
CURRENT_EMBEDDING_MODEL,CURRENT_PASSAGE_VERSION,
type PassageStatus
} from '#/lib/services/embeddings';


// =============================================================================
// Passage embeddings (Tier 2) — moment search across the library.
// =============================================================================

export type PassageCoverage = {
  total: number;
  current: number;
  stale: number;
  missing: number;
  currentModel: string;
  currentVersion: number;
  /** See EmbeddingCoverage.error. */
  error?: string;
};

export const getPassageCoverage = createServerFn({ method: 'GET' }).handler(
  async (): Promise<PassageCoverage> => {
    const { videos, error } = await listAllVideosForEmbeddingService(['passageEmbeddings']);
    if (error) {
      return {
        total: 0,
        current: 0,
        stale: 0,
        missing: 0,
        currentModel: CURRENT_EMBEDDING_MODEL,
        currentVersion: CURRENT_PASSAGE_VERSION,
        error,
      };
    }
    let current = 0;
    let stale = 0;
    let missing = 0;
    for (const v of videos) {
      const s = passageStatus(v.passageEmbeddings);
      if (s === 'current') current += 1;
      else if (s === 'stale') stale += 1;
      else missing += 1;
    }
    return {
      total: videos.length,
      current,
      stale,
      missing,
      currentModel: CURRENT_EMBEDDING_MODEL,
      currentVersion: CURRENT_PASSAGE_VERSION,
    };
  },
);

const ReindexPassagesSchema = z.object({
  scope: z.enum(['missing', 'stale', 'all']).default('missing'),
  force: z.boolean().optional(),
});

export type ReindexPassagesResult = {
  status: 'ok';
  scope: 'missing' | 'stale' | 'all';
  total: number;
  targeted: number;
  succeeded: number;
  failed: number;
  totalChunks: number;
  errors: Array<{ youtubeVideoId: string; error: string }>;
  tookMs: number;
} | { status: 'error'; error: string };

export const reindexAllPassages = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof ReindexPassagesSchema>) =>
    ReindexPassagesSchema.parse(data),
  )
  .handler(async ({ data }): Promise<ReindexPassagesResult> => {
    const started = performance.now();
    const { videos, error } = await listAllVideosForEmbeddingService(['passageEmbeddings']);
    if (error) return { status: 'error', error };

    const candidates = data.force
      ? videos
      : videos.filter((v) => {
          const s: PassageStatus = passageStatus(v.passageEmbeddings);
          if (data.scope === 'missing') return s === 'missing';
          if (data.scope === 'stale') return s === 'stale';
          return s !== 'current';
        });

    const errors: Array<{ youtubeVideoId: string; error: string }> = [];
    let succeeded = 0;
    let totalChunks = 0;

    // Serial across videos — each video internally batches chunk embeds at
    // concurrency 2. Parallel video-level would thrash Ollama for no gain.
    for (const video of candidates) {
      try {
        const tx =
          video.transcript ??
          (await fetchTranscriptByVideoIdService(video.youtubeVideoId).catch(
            () => null,
          ));
        const segments = tx?.rawSegments ?? [];
        if (segments.length === 0) {
          errors.push({
            youtubeVideoId: video.youtubeVideoId,
            error: 'no raw transcript segments — regenerate summary first',
          });
          continue;
        }
        const passages = await computePassageIndex({ video, segments });
        if (passages.chunks.length === 0) {
          errors.push({
            youtubeVideoId: video.youtubeVideoId,
            error: 'transcript produced no passages',
          });
          continue;
        }
        const saved = await updateVideoPassagesService({
          documentId: video.documentId,
          passageEmbeddings: passages,
        });
        if (!saved.success) {
          errors.push({
            youtubeVideoId: video.youtubeVideoId,
            error: saved.error,
          });
          continue;
        }
        totalChunks += passages.chunks.length;
        succeeded += 1;
      } catch (err) {
        errors.push({
          youtubeVideoId: video.youtubeVideoId,
          error: err instanceof Error ? err.message : 'passage embed failed',
        });
      }
    }

    return {
      status: 'ok',
      scope: data.scope,
      total: videos.length,
      targeted: candidates.length,
      succeeded,
      failed: errors.length,
      totalChunks,
      errors,
      tookMs: Math.round(performance.now() - started),
    };
  });

// =============================================================================
// searchLibraryPassages — moment search. Embeds the query, cosine-ranks
// every passage across every video with a current passage index. Returns
// the top matches paired with minimal video metadata so the UI can render
// "this moment at 4:32 in <video title>".
// =============================================================================

const SearchLibraryPassagesSchema = z.object({
  query: z.string().min(1).max(500),
  limit: z.number().int().min(1).max(50).optional(),
  minScore: z.number().min(-1).max(1).optional(),
});

export type LibraryPassageHit = {
  video: {
    documentId: string;
    youtubeVideoId: string;
    videoTitle: string | null;
    videoAuthor: string | null;
    videoThumbnailUrl: string | null;
  };
  passage: {
    text: string;
    startSec: number;
    endSec: number;
    score: number;
  };
};

export type SearchLibraryPassagesResult =
  | { status: 'ok'; hits: LibraryPassageHit[] }
  | { status: 'error'; error: string };

// Hybrid passage search: dense cosine + BM25, merged with Reciprocal Rank
// Fusion. Dense catches synonyms and intent; BM25 catches exact rare tokens
// (proper nouns like "Qwen", "Kimi", "MCP") that dense vectors
// systematically under-weight. The constants and the merge itself live in
// lib/services/retrieval.ts.

export const searchLibraryPassages = createServerFn({ method: 'GET' })
  .validator((data: z.input<typeof SearchLibraryPassagesSchema>) =>
    SearchLibraryPassagesSchema.parse(data),
  )
  .handler(async ({ data }): Promise<SearchLibraryPassagesResult> => {
    let qVec: number[];
    try {
      qVec = await embedText(data.query, 'query');
    } catch (err) {
      return {
        status: 'error',
        error: err instanceof Error ? err.message : 'query embedding failed',
      };
    }

    const { videos: all, error: corpusError } =
      await listAllVideosForEmbeddingService(['passageEmbeddings']);
    if (corpusError) return { status: 'error', error: corpusError };
    const limit = data.limit ?? 20;
    const minScore = data.minScore ?? 0.4;

    const flat = flattenPassages(all);
    if (flat.length === 0) return { status: 'ok', hits: [] };

    const ranking = rankPassages(flat, qVec, data.query);

    // Diagnostic — top-10 from each retriever and the RRF merge, before the
    // minScore filter. Helps spot "BM25 found it, cosine didn't, and
    // minScore killed it" and similar failures in production data.
    // eslint-disable-next-line no-console
    console.log('[searchLibraryPassages]', {
      query: data.query,
      passages: flat.length,
      bm25Size: ranking.bm25Order.length,
      denseTop10: ranking.denseOrder.slice(0, 10).map((i) => ({
        title: flat[i].video.videoTitle,
        start: flat[i].startSec,
        score: ranking.cosineScores[i].toFixed(3),
        text: flat[i].text.slice(0, 80),
      })),
      bm25Top10: ranking.bm25Order.slice(0, 10).map((i) => ({
        title: flat[i].video.videoTitle,
        start: flat[i].startSec,
        text: flat[i].text.slice(0, 80),
      })),
      rrfTop10: ranking.ranked.slice(0, 10).map((r) => ({
        title: flat[r.index].video.videoTitle,
        start: flat[r.index].startSec,
        cosine: r.cosineScore.toFixed(3),
        rrf: r.rrfScore.toFixed(4),
      })),
    });

    // `score` shown in the UI is the cosine score (the familiar "% match").
    // RRF drives the ORDER; minScore still gates, so pure-keyword matches
    // with no semantic signal don't leak in as noise. The per-video cap
    // keeps one long video from saturating the list.
    const ranked: LibraryPassageHit[] = capPerVideo(
      ranking.ranked.filter((x) => x.cosineScore >= minScore),
      (x) => flat[x.index].video.documentId,
    )
      .slice(0, limit)
      .map(({ index, cosineScore }) => {
        const p = flat[index];
        return {
          video: {
            documentId: p.video.documentId,
            youtubeVideoId: p.video.youtubeVideoId,
            videoTitle: p.video.videoTitle,
            videoAuthor: p.video.videoAuthor,
            videoThumbnailUrl: p.video.videoThumbnailUrl,
          },
          passage: {
            text: p.text,
            startSec: p.startSec,
            endSec: p.endSec,
            score: cosineScore,
          },
        };
      });

    return { status: 'ok', hits: ranked };
  });
