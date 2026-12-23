import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
fetchVideoByVideoIdService,
fetchVideoFieldsByVideoIdService,listAllVideosForEmbeddingService,stripVideoForClient,
updateVideoEmbeddingService,type StrapiVideo
} from '#/lib/services/videos';
import {
rankRelatedVideos,
rankVideosByQuery
} from '#/lib/services/retrieval';
import {
computeVideoEmbedding,embedText,
embeddingStatus,CURRENT_EMBEDDING_MODEL,
CURRENT_EMBEDDING_VERSION,type VideoEmbeddingStatus
} from '#/lib/services/embeddings';

import { VideoIdOnlySchema } from './video-id.schemas';

// =============================================================================
// Embeddings
//
// - `getEmbeddingStatus` — quick check for the UI (missing / stale / current)
//   without pulling the full vector.
// - `regenerateVideoEmbedding` — recompute + persist, used by the button on
//   the learn page when the embedding is missing or stale.
// =============================================================================

export type EmbeddingStatusResult =
  | {
      status: VideoEmbeddingStatus;
      generatedAt: string | null;
      model: string | null;
      version: number | null;
      currentModel: string;
      currentVersion: number;
    }
  | { status: 'error'; error: string };

export const getEmbeddingStatus = createServerFn({ method: 'GET' })
  .validator((data: z.input<typeof VideoIdOnlySchema>) =>
    VideoIdOnlySchema.parse(data),
  )
  .handler(async ({ data }): Promise<EmbeddingStatusResult> => {
    const video = await fetchVideoFieldsByVideoIdService(data.videoId, 'embedding');
    if (!video) return { status: 'error', error: 'Video not found' };
    return {
      status: embeddingStatus(video),
      generatedAt: video.embeddingGeneratedAt,
      model: video.embeddingModel,
      version: video.embeddingVersion,
      currentModel: CURRENT_EMBEDDING_MODEL,
      currentVersion: CURRENT_EMBEDDING_VERSION,
    };
  });

export type RegenerateEmbeddingResult =
  | {
      status: 'ok';
      dims: number;
      model: string;
      version: number;
      generatedAt: string;
    }
  | { status: 'error'; error: string };

export const regenerateVideoEmbedding = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof VideoIdOnlySchema>) =>
    VideoIdOnlySchema.parse(data),
  )
  .handler(async ({ data }): Promise<RegenerateEmbeddingResult> => {
    const video = await fetchVideoByVideoIdService(data.videoId);
    if (!video) return { status: 'error', error: 'Video not found' };
    if (video.summaryStatus !== 'generated') {
      return {
        status: 'error',
        error: 'Summary not ready — generate the summary before embedding.',
      };
    }
    try {
      const computed = await computeVideoEmbedding(video);
      const saved = await updateVideoEmbeddingService({
        documentId: video.documentId,
        embedding: computed.embedding,
        model: computed.model,
        version: computed.version,
        generatedAt: computed.generatedAt,
      });
      if (!saved.success) {
        return { status: 'error', error: saved.error };
      }
      return {
        status: 'ok',
        dims: computed.embedding.length,
        model: computed.model,
        version: computed.version,
        generatedAt: computed.generatedAt,
      };
    } catch (err) {
      return {
        status: 'error',
        error: err instanceof Error ? err.message : 'Embedding failed',
      };
    }
  });

// =============================================================================
// Embedding coverage — quick stats for the UI ("N/M videos embedded").
// =============================================================================

export type EmbeddingCoverage = {
  total: number;
  current: number;
  stale: number;
  missing: number;
  currentModel: string;
  currentVersion: number;
  /** Set when the library couldn't be read. The counts above are then
   *  meaningless — render the error, not "0 stale". */
  error?: string;
};

export const getEmbeddingCoverage = createServerFn({ method: 'GET' }).handler(
  async (): Promise<EmbeddingCoverage> => {
    const { videos, error } = await listAllVideosForEmbeddingService(['summaryEmbedding']);
    if (error) {
      return {
        total: 0,
        current: 0,
        stale: 0,
        missing: 0,
        currentModel: CURRENT_EMBEDDING_MODEL,
        currentVersion: CURRENT_EMBEDDING_VERSION,
        error,
      };
    }
    let current = 0;
    let stale = 0;
    let missing = 0;
    for (const v of videos) {
      const s = embeddingStatus(v);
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
      currentVersion: CURRENT_EMBEDDING_VERSION,
    };
  },
);


// =============================================================================
// Backfill — walk videos and compute embeddings for anything that doesn't
// have a current vector. `scope` controls which rows to touch:
//   'missing' — only rows with no vector at all (default; safest)
//   'stale'   — only rows whose model/version doesn't match current
//   'all'     — 'missing' ∪ 'stale'
//
// Concurrency is bounded (3) — Ollama's /api/embeddings serializes anyway
// and we don't want to overwhelm a laptop running Gemma + embeddings at
// the same time.
// =============================================================================

const ReindexSchema = z.object({
  scope: z.enum(['missing', 'stale', 'all']).default('missing'),
  // When true, reindex every generated-summary video regardless of stored
  // status. Bypasses the stale/missing gate. Used from the "Force reindex"
  // button when the user suspects stored vectors are wrong despite being
  // labeled current.
  force: z.boolean().optional(),
});

export type ReindexResult = {
  status: 'ok';
  scope: 'missing' | 'stale' | 'all';
  total: number;
  targeted: number;
  succeeded: number;
  failed: number;
  errors: Array<{ youtubeVideoId: string; error: string }>;
  tookMs: number;
} | { status: 'error'; error: string };

export const reindexAllEmbeddings = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof ReindexSchema>) =>
    ReindexSchema.parse(data),
  )
  .handler(async ({ data }): Promise<ReindexResult> => {
    const started = performance.now();
    const { videos, error } = await listAllVideosForEmbeddingService(['summaryEmbedding']);
    // Backfilling a partial library would report success having skipped
    // whatever didn't load. Refuse instead.
    if (error) return { status: 'error', error };

    const candidates = data.force
      ? videos
      : videos.filter((v) => {
          const s = embeddingStatus(v);
          if (data.scope === 'missing') return s === 'missing';
          if (data.scope === 'stale') return s === 'stale';
          return s !== 'current';
        });

    const errors: Array<{ youtubeVideoId: string; error: string }> = [];
    let succeeded = 0;
    let cursor = 0;
    const CONCURRENCY = 3;

    const processOne = async (video: StrapiVideo) => {
      try {
        const computed = await computeVideoEmbedding(video);
        const saved = await updateVideoEmbeddingService({
          documentId: video.documentId,
          embedding: computed.embedding,
          model: computed.model,
          version: computed.version,
          generatedAt: computed.generatedAt,
        });
        if (!saved.success) {
          errors.push({ youtubeVideoId: video.youtubeVideoId, error: saved.error });
          return;
        }
        succeeded += 1;
      } catch (err) {
        errors.push({
          youtubeVideoId: video.youtubeVideoId,
          error: err instanceof Error ? err.message : 'embed failed',
        });
      }
    };

    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (true) {
        const i = cursor++;
        if (i >= candidates.length) return;
        await processOne(candidates[i]);
      }
    });
    await Promise.all(workers);

    return {
      status: 'ok',
      scope: data.scope,
      total: videos.length,
      targeted: candidates.length,
      succeeded,
      failed: errors.length,
      errors,
      tookMs: Math.round(performance.now() - started),
    };
  });

// =============================================================================
// relatedVideos — semantic neighbors for one video. In-memory cosine over all
// current-vector rows in the library. Returns minimal video metadata + score.
// =============================================================================

const RelatedVideosSchema = z.object({
  videoId: z.string().min(1).max(64),
  limit: z.number().int().min(1).max(50).optional(),
  minScore: z.number().min(-1).max(1).optional(),
});

export type RelatedVideo = {
  documentId: string;
  youtubeVideoId: string;
  videoTitle: string | null;
  videoAuthor: string | null;
  videoThumbnailUrl: string | null;
  score: number;
};

export type RelatedVideosResult =
  | { status: 'ok'; results: RelatedVideo[]; reason?: undefined }
  | {
      status: 'ok';
      results: [];
      reason: 'target-missing-embedding' | 'no-candidates';
    }
  | { status: 'error'; error: string };

// Hybrid related-videos: treat the target video as a "query" — its
// topical text goes through BM25 to find candidates sharing exact rare
// tokens (proper nouns like "Strapi", "Ollama", company names); its
// embedding vector goes through cosine to find topically-similar
// candidates. RRF-merge the two rankings.
//
// Why the dense-only version fails: "Strapi" embeds weakly in
// nomic-embed-text (rare token → low contribution to the final vector),
// so the target's vector is dominated by generic dev-tech semantics.
// Other Strapi videos end up ranked below generic API/auth/tool videos.
// BM25 catches the proper-noun overlap the dense path misses.
export const relatedVideos = createServerFn({ method: 'GET' })
  .validator((data: z.input<typeof RelatedVideosSchema>) =>
    RelatedVideosSchema.parse(data),
  )
  .handler(async ({ data }): Promise<RelatedVideosResult> => {
    // The full row: rankRelatedVideos queries BM25 with the target's whole
    // search text (overview, takeaways, sections, tags), not just its vector.
    const target = await fetchVideoByVideoIdService(data.videoId);
    if (!target) return { status: 'error', error: 'Video not found' };
    if (embeddingStatus(target) !== 'current') {
      return {
        status: 'ok',
        results: [],
        reason: 'target-missing-embedding',
      };
    }
    const targetVec = target.summaryEmbedding as number[];

    const { videos: all, error: corpusError } =
      await listAllVideosForEmbeddingService(['summaryEmbedding']);
    if (corpusError) return { status: 'error', error: corpusError };
    const limit = data.limit ?? 6;
    const minScore = data.minScore ?? 0.5;

    const candidates = all.filter(
      (v) =>
        v.documentId !== target.documentId &&
        embeddingStatus(v) === 'current' &&
        Array.isArray(v.summaryEmbedding),
    );

    if (candidates.length === 0) {
      return { status: 'ok', results: [], reason: 'no-candidates' };
    }

    const ranking = rankRelatedVideos(target, candidates, targetVec);

    // Diagnostic — same shape as the other hybrid server functions, so we
    // can spot "target's rare tokens got filtered and BM25 had nothing to
    // work with" and similar failures in production data.
    // eslint-disable-next-line no-console
    console.log('[relatedVideos]', {
      target: target.videoTitle,
      candidates: candidates.length,
      bm25Size: ranking.bm25Order.length,
      targetTags: Array.from(ranking.targetTags),
      targetTitleTokens: Array.from(ranking.targetTitleTokens),
      denseTop10: ranking.denseOrder.slice(0, 10).map((i) => ({
        title: candidates[i].videoTitle,
        score: ranking.cosineScores[i].toFixed(3),
      })),
      bm25Top10: ranking.bm25Order.slice(0, 10).map((i) => ({
        title: candidates[i].videoTitle,
      })),
      rrfTop10: ranking.ranked.slice(0, 10).map((r) => ({
        title: candidates[r.index].videoTitle,
        cosine: r.cosineScore.toFixed(3),
        rrf: r.rrfScore.toFixed(4),
        tagBoost: ranking.tagBoosts.get(r.index) ?? null,
        titleBoost: ranking.titleBoosts.get(r.index) ?? null,
      })),
    });

    const results: RelatedVideo[] = ranking.ranked
      .filter((x) => x.cosineScore >= minScore)
      .slice(0, limit)
      .map(({ index, cosineScore }) => ({
        documentId: candidates[index].documentId,
        youtubeVideoId: candidates[index].youtubeVideoId,
        videoTitle: candidates[index].videoTitle,
        videoAuthor: candidates[index].videoAuthor,
        videoThumbnailUrl: candidates[index].videoThumbnailUrl,
        score: cosineScore,
      }));

    if (results.length === 0) {
      return { status: 'ok', results: [], reason: 'no-candidates' };
    }

    return { status: 'ok', results };
  });

// =============================================================================
// semanticSearchVideos — library-wide semantic search. Same cosine path as
// relatedVideos but seeded from an ad-hoc query string instead of a video.
// =============================================================================

const SemanticSearchSchema = z.object({
  query: z.string().min(1).max(500),
  // Bumped from 50 → 100 to give the feed's client-side pagination
  // enough rows to page through. The server-side cost is unchanged
  // (cosine-vs-everything is the same work either way; only the
  // top-N cutoff changes).
  limit: z.number().int().min(1).max(100).optional(),
  minScore: z.number().min(-1).max(1).optional(),
});

// Hit = full Video row + similarity score. Returning the full row lets the
// feed render its normal VideoCard with verdict/status unchanged.
export type SemanticHit = { video: StrapiVideo; score: number };

export type SemanticSearchResult =
  | { status: 'ok'; hits: SemanticHit[] }
  | { status: 'error'; error: string };

// Hybrid video search on the feed — same RRF pattern as passage search.
// Without BM25, proper-noun queries ("MCP", "Strapi", "Qwen") rank
// generic developer content above the videos actually about those tools.
export const semanticSearchVideos = createServerFn({ method: 'GET' })
  .validator((data: z.input<typeof SemanticSearchSchema>) =>
    SemanticSearchSchema.parse(data),
  )
  .handler(async ({ data }): Promise<SemanticSearchResult> => {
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
      await listAllVideosForEmbeddingService(['summaryEmbedding']);
    if (corpusError) return { status: 'error', error: corpusError };
    const limit = data.limit ?? 20;
    const minScore = data.minScore ?? 0.35;

    const candidates = all.filter(
      (v) =>
        embeddingStatus(v) === 'current' && Array.isArray(v.summaryEmbedding),
    );
    if (candidates.length === 0) return { status: 'ok', hits: [] };

    const ranking = rankVideosByQuery(candidates, qVec, data.query);

    // Diagnostic — top-10 from each retriever before the minScore filter.
    // eslint-disable-next-line no-console
    console.log('[semanticSearchVideos]', {
      query: data.query,
      candidates: candidates.length,
      bm25Size: ranking.bm25Order.length,
      denseTop10: ranking.denseOrder.slice(0, 10).map((i) => ({
        title: candidates[i].videoTitle,
        score: ranking.cosineScores[i].toFixed(3),
      })),
      bm25Top10: ranking.bm25Order.slice(0, 10).map((i) => ({
        title: candidates[i].videoTitle,
      })),
      rrfTop10: ranking.ranked.slice(0, 10).map((r) => ({
        title: candidates[r.index].videoTitle,
        cosine: r.cosineScore.toFixed(3),
        rrf: r.rrfScore.toFixed(4),
      })),
    });

    const lightened: SemanticHit[] = ranking.ranked
      .filter((x) => x.cosineScore >= minScore)
      .slice(0, limit)
      .map(({ index, cosineScore }) => ({
        video: stripVideoForClient(candidates[index])!,
        score: cosineScore,
      }));

    return { status: 'ok', hits: lightened };
  });
