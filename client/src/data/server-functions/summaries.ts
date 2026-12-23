import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
fetchVideoFieldsByVideoIdService,markSummaryPendingService,updateSectionTimecodeService
} from '#/lib/services/videos';
import {
generateVideoSummary,type GenerationStep
} from '#/lib/services/learning';
import {
clearRecentFailure,
ensureGenerationRunning,
getLiveState,
} from '#/lib/services/generation-state';
import {
markVideoFailedHook,
nudgeSummaryJob,type NudgeResult
} from '#/lib/services/summary-jobs';
import {
DOCUMENT_ID,
GenerationModeSchema
} from '#/lib/validations/post';

import { VideoIdSchema } from './video-id.schemas';

// =============================================================================
// Summary lifecycle — trigger + clear for retry
// =============================================================================

export type TriggerResult = NudgeResult;

const TriggerInputSchema = VideoIdSchema.extend({
  mode: GenerationModeSchema.optional(),
});

export const triggerSummaryGeneration = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof TriggerInputSchema>) =>
    TriggerInputSchema.parse(data),
  )
  // Called by the /learn loader on every poll while the row is pending.
  // No Strapi read: the loader just read the row, and the job reads it
  // again itself if it has to start.
  .handler(async ({ data }): Promise<TriggerResult> => nudgeSummaryJob(data.videoId, { mode: data.mode }));

// Manually override a section's timecode — the escape hatch for AI drift
// that BM25 grounding doesn't fix. Scoped to the single section so edits
// don't race against other summary updates.
export const UpdateSectionTimecodeSchema = z.object({
  documentId: DOCUMENT_ID,
  sectionId: z.number().int().nonnegative(),
  timeSec: z.number().int().min(0).max(24 * 3600), // sanity: <= 24h
});

export const updateSectionTimecode = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof UpdateSectionTimecodeSchema>) =>
    UpdateSectionTimecodeSchema.parse(data),
  )
  .handler(async ({ data }): Promise<{ success: true } | { success: false; error: string }> => {
    return await updateSectionTimecodeService(data);
  });

export const clearSummaryFailure = createServerFn({ method: 'POST' })
  .validator((data: { videoId: string }) => VideoIdSchema.parse(data))
  .handler(async ({ data }): Promise<{ ok: true }> => {
    clearRecentFailure(data.videoId);
    return { ok: true };
  });

// Manual regenerate — for videos that already have a summary but the user
// wants to re-run generation (e.g. after prompt changes or a mediocre result).
// Flips the Strapi row back to 'pending' and kicks off the same background
// job as the share flow. Safe to click while the old summary is on the row;
// fields are overwritten on success, preserved on failure.
export type RegenerateResult =
  | { status: 'started' }
  | { status: 'already_running' }
  | { status: 'error'; error: string };

const RegenerateInputSchema = z.object({
  videoId: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[\w-]+$/),
  // Skip the transcript cache and re-fetch fresh from YouTube. Needed
  // when the uploader updated captions or the cached segments are bad.
  forceRefetch: z.boolean().optional(),
  mode: GenerationModeSchema.optional(),
});

export const regenerateSummary = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof RegenerateInputSchema>) =>
    RegenerateInputSchema.parse(data),
  )
  .handler(async ({ data }): Promise<RegenerateResult> => {
    const video = await fetchVideoFieldsByVideoIdService(data.videoId, 'ref');
    if (!video) {
      return { status: 'error', error: 'Video not found' };
    }

    // User-initiated regenerate: bypass the recent-failure window so
    // the click takes effect even if a prior run just failed.
    clearRecentFailure(data.videoId);

    // The pending-flip is wired as `beforeStart` so it fires only if a
    // job will actually run — `already_running` skips it, avoiding a
    // pointless DB write under contention.
    const result = await ensureGenerationRunning(
      data.videoId,
      () =>
        generateVideoSummary(data.videoId, {
          forceRefetch: data.forceRefetch,
          mode: data.mode,
        }),
      {
        beforeStart: async () => {
          const flip = await markSummaryPendingService(video.documentId);
          if (!flip.success) throw new Error(flip.error);
        },
        onTerminalThrow: () => markVideoFailedHook(data.videoId),
      },
    );
    if (result.status === 'already_running') return { status: 'already_running' };
    if (result.status === 'recently_failed') {
      // Cleared above; reaching here means a separate concurrent run
      // re-set the failure between the clear and the ensure call.
      return { status: 'error', error: result.error };
    }
    if (result.status === 'failed_to_start') {
      return { status: 'error', error: result.error };
    }
    return { status: 'started' };
  });

export type GenerationProgress = {
  step: GenerationStep | null;
  detail: string | null;
  elapsedMs: number | null;
  detailElapsedMs: number | null;
};

// POST (not GET) to sidestep any HTTP caching that would serve stale
// progress back to the UI while the background job keeps advancing. Also
// logs every read so we can spot-check "is the server returning fresh
// state on each poll tick" against what the UI shows.
export const getGenerationProgress = createServerFn({ method: 'POST' })
  .validator((data: { videoId: string }) => VideoIdSchema.parse(data))
  .handler(async ({ data }): Promise<GenerationProgress> => {
    const live = getLiveState(data.videoId);
    if (live.status !== 'running') {
      return { step: null, detail: null, elapsedMs: null, detailElapsedMs: null };
    }
    // eslint-disable-next-line no-console
    console.log(
      `[${new Date().toISOString().slice(11, 23)}] [progress ${data.videoId}] ${live.step ?? '—'}${live.detail ? ` · ${live.detail}` : ''} (step +${Math.round(live.elapsedMs / 1000)}s, detail +${Math.round(live.detailElapsedMs / 1000)}s)`,
    );
    return {
      step: live.step,
      detail: live.detail,
      elapsedMs: live.elapsedMs,
      detailElapsedMs: live.detailElapsedMs,
    };
  });
