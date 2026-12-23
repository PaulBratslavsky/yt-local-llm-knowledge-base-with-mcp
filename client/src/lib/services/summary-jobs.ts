// Starting and nudging the background summary job for one video.
//
// The job reads the Video row itself (resolveGenerationInputs), so nothing
// here needs to: a nudge while the job runs is an in-memory check. The
// /learn page nudges on every 3 s poll while a summary is pending.

import {
  ensureGenerationRunning,
  type EnsureResult,
  type RecentFailureKind,
} from './generation-state';
import { generateVideoSummary, type GenerationMode } from './learning';
import { fetchVideoFieldsByVideoIdService, markSummaryFailedService } from './videos';

// Fires only when the run threw instead of returning a failure, so the
// durable Strapi row never stays `pending`. A returned failure has already
// marked the row itself.
export async function markVideoFailedHook(videoId: string): Promise<void> {
  try {
    const row = await fetchVideoFieldsByVideoIdService(videoId, 'ref');
    if (row) await markSummaryFailedService(row.documentId, 'Generation crashed — see the app log.');
  } catch (err) {
    console.error('[generation] mark-failed itself failed', { videoId, err });
  }
}

export function startSummaryJob(
  videoId: string,
  opts: { mode?: GenerationMode; beforeStart?: () => Promise<void> } = {},
): Promise<EnsureResult> {
  return ensureGenerationRunning(videoId, () => generateVideoSummary(videoId, { mode: opts.mode }), {
    beforeStart: opts.beforeStart,
    onTerminalThrow: () => markVideoFailedHook(videoId),
  });
}

export type NudgeResult =
  | { status: 'running' }
  | { status: 'error'; error: string; kind: RecentFailureKind | null };

// Make sure a pending video's job is running. No Strapi read: the caller
// already knows the row is pending, and a job that starts reads it anyway.
export async function nudgeSummaryJob(
  videoId: string,
  opts: { mode?: GenerationMode } = {},
): Promise<NudgeResult> {
  const result = await startSummaryJob(videoId, opts);
  if (result.status === 'recently_failed') {
    return { status: 'error', error: result.error, kind: result.kind };
  }
  if (result.status === 'failed_to_start') {
    return { status: 'error', error: result.error, kind: null };
  }
  return { status: 'running' };
}
