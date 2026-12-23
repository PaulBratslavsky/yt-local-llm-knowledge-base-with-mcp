import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
fetchVideoByVideoIdService,updateVideoFinalScoreService,
updateVideoSignalScoresService,
updateVideoValueScoreService,
updateVideoVerdictService,type StrapiVideo
} from '#/lib/services/videos';
import {
backfillScoreFromVerdict,
computeFinalScore,
scoresFromTranscript,
} from '#/lib/services/scores';
import { strapiFetch } from '#/lib/services/strapi-client';
import { runBackfill,type BackfillRunResult } from '#/lib/services/backfill';
import { friendlyBackendError } from '#/lib/services/backend-errors';
import {
regenerateVerdictForVideo
} from '#/lib/services/learning';

import { VideoIdSchema } from './video-id.schemas';

// =============================================================================
// Verdict score backfill
//
// Walks every Video that already has a `watchVerdict` but no `valueScore`
// and SQL-updates the score from the verdict via `backfillScoreFromVerdict`.
// No AI calls — runs in milliseconds. Used by the Settings UI for older
// rows generated before the `valueScore` field existed.
// =============================================================================

export type BackfillValueScoresResult = BackfillRunResult;

/** A missing-row count, or why it couldn't be read. `missing` is 0 when
 *  `error` is set and must not be shown as "all done" (M-13). */
export type MissingCount = { missing: number; error?: string };

export const countMissingValueScores = createServerFn({ method: 'GET' })
  .handler(async (): Promise<MissingCount> => {
    const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
      query: {
        filters: {
          watchVerdict: { $notNull: true },
          valueScore: { $null: true },
        },
        // Light fields — we just want the count via meta.pagination.total.
        fields: ['documentId'],
        pagination: { page: 1, pageSize: 1, withCount: true },
      },
    });
    if (!result.ok) return { missing: 0, error: friendlyBackendError(result.status, result.error) };
    return { missing: result.meta?.pagination?.total ?? 0 };
  });

export const backfillValueScores = createServerFn({ method: 'POST' })
  .handler(async (): Promise<BackfillRunResult> =>
    runBackfill<StrapiVideo>({
      pageSize: 100,
      readPage: (start, limit) =>
        strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
          query: {
            filters: { watchVerdict: { $notNull: true }, valueScore: { $null: true } },
            // signalScore too: finalScore blends it (it was missing here, so
            // the backfilled finalScore ignored the signal score).
            fields: ['watchVerdict', 'signalScore'],
            sort: 'id:asc',
            pagination: { start, limit, withCount: true },
          },
        }),
      process: async (row) => {
        if (!row.watchVerdict) return 'skipped';
        const score = backfillScoreFromVerdict(row.watchVerdict);
        const finalScore = computeFinalScore(score, row.signalScore) ?? score;
        // 'derived' so UI surfaces can treat it as a placeholder.
        const write = await updateVideoValueScoreService({
          documentId: row.documentId,
          valueScore: score,
          valueScoreSource: 'derived',
          finalScore,
        });
        return write.success ? 'updated' : { failed: write.error };
      },
    }),
  );

// =============================================================================
// AI verdict regeneration
//
// Re-rates ONE video's verdict (watchVerdict + valueScore + verdictSummary
// + verdictReason) by running the verdict-only AI path. Used by the
// per-video "Regenerate verdict" UI button.
//
// The Settings bulk path calls this in a loop, one video at a time. Loop
// lives client-side so progress is naturally visible and the work is
// cancellable by closing the page.
// =============================================================================

export type RegenerateVerdictResult =
  | {
      status: 'ok';
      watchVerdict: 'skip' | 'skim' | 'worth_it';
      valueScore: number;
    }
  | { status: 'error'; error: string };

const RegenerateVerdictSchema = VideoIdSchema;

export const regenerateVideoVerdict = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof RegenerateVerdictSchema>) =>
    RegenerateVerdictSchema.parse(data),
  )
  .handler(async ({ data }): Promise<RegenerateVerdictResult> => {
    const generation = await regenerateVerdictForVideo(data.videoId);
    if (!generation.success) {
      return { status: 'error', error: generation.error };
    }

    const video = await fetchVideoByVideoIdService(data.videoId);
    if (!video) {
      return { status: 'error', error: 'Video not found after regen' };
    }

    // Recompute the hybrid finalScore against the row's existing
    // signalScore (which we don't touch in the verdict-only path).
    const finalScore =
      computeFinalScore(generation.data.valueScore, video.signalScore) ??
      generation.data.valueScore;
    const write = await updateVideoVerdictService({
      documentId: video.documentId,
      watchVerdict: generation.data.watchVerdict,
      verdictSummary: generation.data.verdictSummary,
      verdictReason: generation.data.verdictReason,
      valueScore: generation.data.valueScore,
      finalScore,
    });
    if (!write.success) {
      return { status: 'error', error: write.error };
    }

    return {
      status: 'ok',
      watchVerdict: generation.data.watchVerdict,
      valueScore: generation.data.valueScore,
    };
  });

// Light list endpoint that returns just the videoIds eligible for verdict
// regeneration (have a transcript, currently `summaryStatus: 'generated'`).
// The Settings bulk path uses this to know which rows to iterate over.
export type RegenerableVideo = {
  videoId: string;
  videoTitle: string | null;
};

/** Every generated video, or why the list could not be read. Never a
 *  partial list (M-13). */
export type RegenerableVideosResult =
  | { status: 'ok'; videos: RegenerableVideo[] }
  | { status: 'error'; error: string };

export const listRegenerableVideos = createServerFn({ method: 'GET' })
  .handler(async (): Promise<RegenerableVideosResult> => {
    const out: RegenerableVideo[] = [];
    const PAGE_SIZE = 100;
    for (let page = 1; page <= 50; page += 1) {
      const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
        query: {
          filters: { summaryStatus: { $eq: 'generated' } },
          fields: ['youtubeVideoId', 'videoTitle'],
          sort: 'createdAt:desc',
          pagination: { page, pageSize: PAGE_SIZE, withCount: true },
        },
      });
      if (!result.ok) {
        return { status: 'error', error: friendlyBackendError(result.status, result.error) };
      }
      const rows = result.data ?? [];
      if (rows.length === 0) break;
      for (const row of rows) {
        if (row.youtubeVideoId) {
          out.push({ videoId: row.youtubeVideoId, videoTitle: row.videoTitle ?? null });
        }
      }
      const pageCount = result.meta?.pagination?.pageCount ?? 1;
      if (page >= pageCount) break;
    }
    return { status: 'ok', videos: out };
  });

// =============================================================================
// Signal-score backfill
//
// Walks every video that has a generated summary but no `signalScore`
// computed yet, runs the deterministic content-signals pipeline against
// the cached transcript, and writes the result. No LLM calls — the
// whole library typically completes in seconds.
//
// Different from the verdict regenerate path:
//  • verdict regen runs Ollama on each video (slow, ~5–15s/video)
//  • signal backfill is pure text analysis (fast, ~50ms/video)
// Both can run independently — a video can have signals but no real
// verdict score, or vice versa.
// =============================================================================

type StrapiVideoWithTranscript = StrapiVideo & {
  transcript?: { rawText?: string | null } | null;
};

export const countMissingSignalScores = createServerFn({ method: 'GET' })
  .handler(async (): Promise<MissingCount> => {
    const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
      query: {
        filters: {
          summaryStatus: { $eq: 'generated' },
          signalScore: { $null: true },
        },
        fields: ['documentId'],
        pagination: { page: 1, pageSize: 1, withCount: true },
      },
    });
    if (!result.ok) return { missing: 0, error: friendlyBackendError(result.status, result.error) };
    return { missing: result.meta?.pagination?.total ?? 0 };
  });

export type BackfillSignalScoresResult = BackfillRunResult;

// Single-video signal regenerate. Used by the "Generate score" button on
// the VideoCard — the bulk backfill is overkill for one row, and the
// AI verdict regen path doesn't touch signalScore.
const RegenerateSignalsSchema = VideoIdSchema;

export type RegenerateSignalsResult =
  | { status: 'ok'; signalScore: number }
  | { status: 'error'; error: string };

export const regenerateVideoSignals = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof RegenerateSignalsSchema>) =>
    RegenerateSignalsSchema.parse(data),
  )
  .handler(async ({ data }): Promise<RegenerateSignalsResult> => {
    // Strapi REST: filter by youtubeVideoId, populate transcript so we
    // get rawText + durationSec in one call.
    const fetched = await strapiFetch<StrapiVideoWithTranscript[]>(
      'GET',
      '/api/yt-kb/videos',
      {
        query: {
          filters: { youtubeVideoId: { $eq: data.videoId } },
          populate: { transcript: true },
          pagination: { pageSize: 1 },
        },
      },
    );
    if (!fetched.ok || !fetched.data || fetched.data.length === 0) {
      return { status: 'error', error: 'Video not found' };
    }
    const row = fetched.data[0];
    const rawText = row.transcript?.rawText;
    if (!row.documentId || !rawText) {
      return {
        status: 'error',
        error: 'No cached transcript yet — full Regenerate first.',
      };
    }
    // Same maths as generation (scores.ts); against the row's own valueScore.
    const { signalScores: scores, signalScore: composite, finalScore } = scoresFromTranscript({
      rawText,
      durationSec: row.transcript?.durationSec,
      valueScore: row.valueScore,
    });
    const write = await updateVideoSignalScoresService({
      documentId: row.documentId,
      signalScores: scores,
      signalScore: composite,
      finalScore,
    });
    if (!write.success) return { status: 'error', error: write.error };
    return { status: 'ok', signalScore: composite };
  });

export const backfillSignalScores = createServerFn({ method: 'POST' })
  .handler(async (): Promise<BackfillRunResult> =>
    runBackfill<StrapiVideoWithTranscript>({
      pageSize: 50,
      readPage: (start, limit) =>
        strapiFetch<StrapiVideoWithTranscript[]>('GET', '/api/yt-kb/videos', {
          query: {
            filters: { summaryStatus: { $eq: 'generated' }, signalScore: { $null: true } },
            fields: ['valueScore'],
            // Only the two transcript fields the signals need — not the
            // plugin's searchIndex (M4).
            populate: { transcript: { fields: ['rawText', 'durationSec'] } },
            sort: 'id:asc',
            pagination: { start, limit, withCount: true },
          },
        }),
      process: async (row) => {
        const rawText = row.transcript?.rawText;
        if (!rawText) return 'skipped';
        const { signalScores: scores, signalScore: composite, finalScore } = scoresFromTranscript({
          rawText,
          durationSec: row.transcript?.durationSec,
          valueScore: row.valueScore,
        });
        const write = await updateVideoSignalScoresService({
          documentId: row.documentId,
          signalScores: scores,
          signalScore: composite,
          finalScore,
        });
        return write.success ? 'updated' : { failed: write.error };
      },
    }),
  );

// =============================================================================
// Final-score backfill
//
// Computes the hybrid `finalScore` (weighted blend of valueScore +
// signalScore, see `computeFinalScore`) for any row that has at least
// one of the two component scores but no finalScore yet. Pure SQL
// pass — no LLM, no transcript reads. Runs in milliseconds for the
// whole library.
//
// New videos get finalScore at summary-generation time. This path is
// for the transition window where existing rows have valueScore +
// signalScore but never had a finalScore field to write into.
// =============================================================================

export type BackfillFinalScoresResult = BackfillRunResult;

export const countMissingFinalScores = createServerFn({ method: 'GET' })
  .handler(async (): Promise<MissingCount> => {
    const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
      query: {
        filters: {
          // Eligible: has at least one component score AND no finalScore.
          $or: [
            { valueScore: { $notNull: true } },
            { signalScore: { $notNull: true } },
          ],
          finalScore: { $null: true },
        },
        fields: ['documentId'],
        pagination: { page: 1, pageSize: 1, withCount: true },
      },
    });
    if (!result.ok) return { missing: 0, error: friendlyBackendError(result.status, result.error) };
    return { missing: result.meta?.pagination?.total ?? 0 };
  });

export const backfillFinalScores = createServerFn({ method: 'POST' })
  .handler(async (): Promise<BackfillRunResult> =>
    runBackfill<StrapiVideo>({
      pageSize: 100,
      readPage: (start, limit) =>
        strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
          query: {
            filters: {
              $or: [{ valueScore: { $notNull: true } }, { signalScore: { $notNull: true } }],
              finalScore: { $null: true },
            },
            fields: ['valueScore', 'signalScore'],
            sort: 'id:asc',
            pagination: { start, limit, withCount: true },
          },
        }),
      process: async (row) => {
        const finalScore = computeFinalScore(row.valueScore, row.signalScore);
        if (finalScore === null) return 'skipped';
        const write = await updateVideoFinalScoreService({ documentId: row.documentId, finalScore });
        return write.success ? 'updated' : { failed: write.error };
      },
    }),
  );
