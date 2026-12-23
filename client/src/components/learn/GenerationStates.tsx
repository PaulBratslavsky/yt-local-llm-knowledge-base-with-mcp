import { useState } from 'react';
import { useRouter } from '@tanstack/react-router';
import { Button } from '#/components/ui/button';
import { friendlyOllamaError } from '#/lib/services/ollama-errors';
import { GenerationModeSelect } from '#/components/GenerationModeSelect';
import { useAsyncAction } from '#/lib/hooks/use-async-action';
import {
clearSummaryFailure,regenerateSummary,triggerSummaryGeneration,type GenerationProgress
} from '#/data/server-functions/videos';
import type { StrapiVideo } from '#/lib/services/videos';
import type { GenerationMode } from '#/lib/validations/post';


export const STEPS: Array<{
  key: 'transcript' | 'ai' | 'saving';
  label: string;
  detail: string;
}> = [
  {
    key: 'transcript',
    label: 'Fetch transcript',
    detail: 'Pulling captions from the transcript service.',
  },
  {
    key: 'ai',
    label: 'Run local model',
    detail: 'Your Ollama model is reading the transcript and writing structured notes.',
  },
  {
    key: 'saving',
    label: 'Save to library',
    detail: 'Persisting the summary, sections, takeaways, and action steps.',
  },
];

export function formatElapsed(ms: number | null): string | null {
  if (ms == null) return null;
  if (ms < 1000) return `${ms}ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

export function PendingState({
  videoId,
  progress,
  pollStopped,
}: Readonly<{ videoId: string; progress: GenerationProgress; pollStopped: boolean }>) {
  const router = useRouter();
  const [retryMode, setRetryMode] = useState<GenerationMode>('auto');

  const retry = useAsyncAction();
  const handleForceRetry = () =>
    retry.run(async () => {
      await clearSummaryFailure({ data: { videoId } });
      await triggerSummaryGeneration({ data: { videoId, mode: retryMode } });
      await router.invalidate();
    });

  const currentIndex = progress.step
    ? STEPS.findIndex((s) => s.key === progress.step)
    : -1;
  const elapsed = formatElapsed(progress.elapsedMs);

  return (
    <main className="flex min-h-[60vh] items-center justify-center px-6 py-14 sm:px-10">
      <div className="mx-auto w-full max-w-lg rounded-2xl border border-[var(--line)] bg-[var(--card)] p-8 sm:p-10">
        <div className="flex items-center gap-3">
          <div
            aria-hidden="true"
            className="h-8 w-8 flex-none animate-spin rounded-full border-[3px] border-[var(--line)] border-t-[var(--ink)]"
          />
          <div className="min-w-0">
            <h1 className="display-title text-xl text-[var(--ink)] sm:text-2xl">
              Generating your summary…
            </h1>
            <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
              You can leave this page — the job keeps running.
            </p>
          </div>
        </div>

        <ol className="mt-7 grid gap-3">
          {STEPS.map((step, i) => {
            const status =
              currentIndex === -1
                ? i === 0
                  ? 'active'
                  : 'pending'
                : i < currentIndex
                  ? 'done'
                  : i === currentIndex
                    ? 'active'
                    : 'pending';

            // For the active step, override the generic detail line with
            // the live sub-progress from the server (e.g. "map chunk 10/16")
            // so long map-reduce runs show forward motion instead of sitting
            // on a static label.
            const detailText =
              status === 'active' && progress.detail
                ? progress.detail
                : step.detail;
            const detailElapsed =
              status === 'active' && progress.detailElapsedMs != null
                ? formatElapsed(progress.detailElapsedMs)
                : null;

            return (
              <li
                key={step.key}
                className={`flex items-start gap-3 rounded-xl border px-4 py-3 transition ${
                  status === 'active'
                    ? 'border-[var(--line-strong)] bg-[var(--bg-subtle)]'
                    : 'border-[var(--line)] bg-transparent'
                }`}
              >
                <StepIcon status={status} index={i} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-sm font-medium ${
                        status === 'pending'
                          ? 'text-[var(--ink-muted)]'
                          : 'text-[var(--ink)]'
                      }`}
                    >
                      {step.label}
                    </span>
                    {status === 'active' && elapsed && (
                      <span className="rounded-full bg-[var(--card)] px-2 py-0.5 text-[0.65rem] font-medium text-[var(--ink-muted)]">
                        {elapsed}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <p className="text-xs leading-relaxed text-[var(--ink-muted)]">
                      {detailText}
                    </p>
                    {detailElapsed && status === 'active' && progress.detail && (
                      <span className="rounded-full border border-[var(--line)] px-1.5 py-0.5 text-[0.6rem] font-medium text-[var(--ink-muted)]">
                        {detailElapsed}
                      </span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>

        {pollStopped && (
          <p
            role="status"
            className="mt-6 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          >
            Still generating after 10 minutes, so this page has stopped checking. Use
            Force retry below if the job is stuck, or reload the page to check again.
          </p>
        )}

        <div className="mt-6 border-t border-[var(--line)] pt-4">
          <p className="text-xs text-[var(--ink-muted)]">
            Stuck? The background job may have crashed.
          </p>
          <GenerationModeSelect
            value={retryMode}
            onChange={setRetryMode}
            disabled={retry.running}
            id="force-retry-mode"
            className="mt-3 sm:max-w-sm"
            trailing={
              <Button
                type="button"
                size="pill"
                variant="outline"
                onClick={handleForceRetry}
                disabled={retry.running}
                className="shrink-0"
              >
                {retry.running ? 'Retrying…' : 'Force retry'}
              </Button>
            }
          />
          {retry.error && <p role="alert" className="mt-2 text-xs text-destructive">{retry.error}</p>}
        </div>
      </div>
    </main>
  );
}

export function StepIcon({
  status,
  index,
}: Readonly<{ status: 'done' | 'active' | 'pending'; index: number }>) {
  if (status === 'done') {
    return (
      <span
        aria-hidden="true"
        className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full bg-[var(--ink)] text-[var(--cream)]"
      >
        <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8l3.5 3.5L13 5" />
        </svg>
      </span>
    );
  }
  if (status === 'active') {
    return (
      <span
        aria-hidden="true"
        className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full border-2 border-[var(--ink)] text-[var(--ink)]"
      >
        <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--ink)]" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full border border-[var(--line)] text-[0.65rem] font-semibold text-[var(--ink-muted)]"
    >
      {index + 1}
    </span>
  );
}

export function FailedState({
  video,
  error,
}: Readonly<{ video: StrapiVideo; error?: string }>) {
  const router = useRouter();

  const retry = useAsyncAction();
  const handleRetry = () =>
    retry.run(async () => {
      // Use `regenerateSummary` (not `triggerSummaryGeneration`) here — the
      // latter doesn't flip the DB row from `failed` → `pending`, so the
      // loader keeps seeing `failed` on `router.invalidate()` and re-renders
      // this same FailedState screen indefinitely (background job runs but
      // the UI never sees it because FailedState doesn't poll). Regenerate
      // does the flip in its `beforeStart` hook + clears the recent-failure
      // marker, so the next loader run sees `pending` and the polling UI
      // takes over correctly.
      await regenerateSummary({ data: { videoId: video.youtubeVideoId } });
      await router.invalidate();
    });

  return (
    <main className="page-wrap flex min-h-[60vh] items-center justify-center px-4 py-14">
      <div className="mx-auto max-w-md rounded-2xl border border-destructive/30 bg-destructive/5 p-8 text-center">
        <h1 className="display-title text-2xl text-[var(--ink)]">Generation failed</h1>
        <p className="mt-3 text-sm text-[var(--ink-soft)]">
          The AI model couldn't produce a summary for this video. Retry now, or check your
          Ollama daemon and model.
        </p>
        {error && (
          <p className="mt-3 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-left text-xs text-destructive">
            {friendlyOllamaError(error)}
          </p>
        )}
        <div className="mt-6 flex justify-center gap-2">
          <Button type="button" size="pill" onClick={handleRetry} disabled={retry.running}>
            {retry.running ? 'Retrying…' : 'Retry'}
          </Button>
        </div>
        {retry.error && <p role="alert" className="mt-3 text-xs text-destructive">{retry.error}</p>}
      </div>
    </main>
  );
}

export function UnsharedState({ videoId }: Readonly<{ videoId: string }>) {
  return (
    <main className="page-wrap flex min-h-[60vh] items-center justify-center px-4 py-14">
      <div className="mx-auto max-w-md rounded-2xl border border-[var(--line)] bg-[var(--card)] p-10 text-center">
        <h1 className="display-title text-3xl text-[var(--ink)]">
          This video isn't in the knowledge base yet.
        </h1>
        <p className="mt-3 text-sm text-[var(--ink-soft)]">
          Share it from the new-post page to add it and generate the summary.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button asChild size="pill" variant="outline">
            <a
              href={`https://www.youtube.com/watch?v=${videoId}`}
              target="_blank"
              rel="noreferrer"
            >
              Watch on YouTube
            </a>
          </Button>
        </div>
      </div>
    </main>
  );
}
