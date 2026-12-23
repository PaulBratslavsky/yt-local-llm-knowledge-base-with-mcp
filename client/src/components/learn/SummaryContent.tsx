import { useState } from 'react';
import { useRouter } from '@tanstack/react-router';
import { Button } from '#/components/ui/button';
import {
TimecodeMarkdown,
stripInlineTimecodes,
} from '#/components/TimecodeMarkdown';
import { SectionTimecodeEditor } from '#/components/SectionTimecodeEditor';
import { RelatedVideos } from '#/components/RelatedVideos';
import {
regenerateVideoVerdict
} from '#/data/server-functions/videos';
import type { StrapiVideo,WatchVerdict } from '#/lib/services/videos';
import { EmbeddingPanel,RegenerateButton } from './SummaryTools';


export const VERDICT_LABEL: Record<WatchVerdict, string> = {
  worth_it: 'Worth watching',
  skim: 'Skim it',
  skip: 'Skip',
};

export const VERDICT_BADGE: Record<WatchVerdict, string> = {
  worth_it:
    'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  skim: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  skip: 'border-[var(--line)] bg-[var(--bg-subtle)] text-[var(--ink-muted)]',
};

export const VERDICT_PANEL: Record<WatchVerdict, string> = {
  worth_it: 'border-emerald-500/20 bg-emerald-500/5',
  skim: 'border-amber-500/20 bg-amber-500/5',
  skip: 'border-[var(--line)] bg-[var(--card)]',
};

// The structured-notes view of a video: title/description, verdict block,
// overview, takeaways, walkthrough sections (with timecode chips), action
// steps, and the generation-mode footer with regenerate. Rendered as the
// `summary` tab in the learn page's left pane.
export function SummaryContent({
  video,
}: Readonly<{ video: StrapiVideo }>) {
  return (
    <>
      <header className="mb-10">
        <h1 className="display-title text-3xl leading-[1.1] text-[var(--ink)] sm:text-5xl">
          {video.summaryTitle ?? video.videoTitle ?? 'Video summary'}
        </h1>
        {video.summaryDescription && (
          <p className="mt-4 text-base leading-relaxed text-[var(--ink-soft)] sm:text-lg">
            {video.summaryDescription}
          </p>
        )}
        {(video.videoTitle ?? video.videoAuthor) && (
          <p className="mt-3 text-xs leading-relaxed text-[var(--ink-muted)]">
            Based on{' '}
            {video.videoTitle && (
              <span className="font-medium text-[var(--ink)]">{video.videoTitle}</span>
            )}
            {video.videoAuthor && (
              <>
                {video.videoTitle ? ' by ' : ''}
                <span className="font-medium text-[var(--ink)]">{video.videoAuthor}</span>
              </>
            )}
          </p>
        )}
      </header>
      {video.watchVerdict && video.verdictSummary && (
        <VerdictBlock video={video} />
      )}
      {video.summaryOverview && (
        <section className="mb-10">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            Overview
          </h2>
          <TimecodeMarkdown
            className="chat-md mt-4 text-base leading-relaxed text-[var(--ink-soft)]"
          >
            {video.summaryOverview}
          </TimecodeMarkdown>
        </section>
      )}
      {video.keyTakeaways && video.keyTakeaways.length > 0 && (
        <section className="mb-10">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            Key takeaways
          </h2>
          <ul className="mt-4 grid gap-2.5">
            {video.keyTakeaways.map((t) => (
              <li
                key={t.id}
                className="flex items-start gap-3 rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-3 text-sm leading-relaxed text-[var(--ink-soft)]"
              >
                <span className="mt-[0.4rem] h-1.5 w-1.5 flex-none rounded-full bg-[var(--accent)]" />
                <TimecodeMarkdown className="chat-md min-w-0 flex-1">
                  {t.text}
                </TimecodeMarkdown>
              </li>
            ))}
          </ul>
        </section>
      )}
      {video.sections && video.sections.length > 0 && (
        <section className="mb-10">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            Walkthrough
          </h2>
          <div className="mt-4 grid gap-3">
            {[...video.sections]
              .sort((a, b) => {
                const aT = typeof a.timeSec === 'number' ? a.timeSec : Number.MAX_SAFE_INTEGER;
                const bT = typeof b.timeSec === 'number' ? b.timeSec : Number.MAX_SAFE_INTEGER;
                return aT - bT;
              })
              .map((s) => {
                const hasTime = typeof s.timeSec === 'number';
                return (
                  <article
                    key={s.id}
                    className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5 sm:p-6"
                  >
                    <header className="flex items-start justify-between gap-3">
                      <h3 className="flex-1 text-base font-semibold leading-snug text-[var(--ink)]">
                        {s.heading}
                      </h3>
                      {hasTime && (
                        <SectionTimecodeEditor
                          documentId={video.documentId}
                          sectionId={s.id}
                          timeSec={s.timeSec as number}
                        />
                      )}
                    </header>
                    <TimecodeMarkdown className="chat-md mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
                      {stripInlineTimecodes(s.body)}
                    </TimecodeMarkdown>
                  </article>
                );
              })}
          </div>
        </section>
      )}
      {video.actionSteps && video.actionSteps.length > 0 && (
        <section className="mb-10">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            Your plan
          </h2>
          <p className="mt-2 text-sm text-[var(--ink-muted)]">
            Concrete things to try this week, based on the video.
          </p>
          <ol className="mt-5 grid gap-3">
            {video.actionSteps.map((step, i) => (
              <li
                key={step.id}
                className="flex gap-4 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5 sm:p-6"
              >
                <span className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-[var(--ink)] text-sm font-bold text-[var(--cream)]">
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-base font-semibold leading-snug text-[var(--ink)]">
                    {step.title}
                  </h3>
                  <TimecodeMarkdown className="chat-md mt-1.5 text-sm leading-relaxed text-[var(--ink-soft)]">
                    {step.body}
                  </TimecodeMarkdown>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}
      <footer className="mt-12 border-t border-[var(--line)] pt-5 text-xs text-[var(--ink-muted)]">
        <h3 className="mb-3 text-sm font-medium text-[var(--ink)]">
          Generation mode
        </h3>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-xl">
            Auto-generated{video.aiModel ? ` by ${video.aiModel}` : ''}. Summaries are AI-
            produced and may miss nuance — treat them as reading notes, not a replacement
            for the video itself.
          </p>
          <RegenerateButton videoId={video.youtubeVideoId} />
        </div>
        <EmbeddingPanel video={video} />
      </footer>
      <RelatedVideos videoId={video.youtubeVideoId} />
    </>
  );
}

// Verdict + content-score panel with a per-video "Regenerate verdict" action.
// Rendered above the summary overview when the video has a watchVerdict
// + verdictSummary. The regenerate button re-rates ONLY the verdict
// (watchVerdict, valueScore, verdictSummary, verdictReason) without
// touching sections / takeaways / action steps — much faster than a full
// summary regen. Use the existing summary "Regenerate" pill at the bottom
// of the page for a complete redo.
export function VerdictBlock({ video }: Readonly<{ video: StrapiVideo }>) {
  const router = useRouter();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!video.watchVerdict || !video.verdictSummary) return null;

  const handleRegenerate = async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      const result = await regenerateVideoVerdict({
        data: { videoId: video.youtubeVideoId },
      });
      if (result.status === 'error') {
        setError(result.error);
        return;
      }
      await router.invalidate();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Regenerate failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <section
      className={`mb-10 rounded-2xl border p-5 sm:p-6 ${VERDICT_PANEL[video.watchVerdict]}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wider ${VERDICT_BADGE[video.watchVerdict]}`}
        >
          {VERDICT_LABEL[video.watchVerdict]}
        </span>
        <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
          Should I watch this?
        </h2>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {typeof video.finalScore === 'number' && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
              title="Content score (0–100). Hybrid blend: 60% programmatic signals + 40% LLM judgement. Sub-scores below."
              aria-label={`Content score: ${video.finalScore} out of 100`}
            >
              <span>Content score</span>
              <span className="text-[var(--ink)]">{video.finalScore}</span>
            </span>
          )}
          {typeof video.signalScore === 'number' && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[0.6rem] font-medium uppercase tracking-wider text-[var(--ink-muted)]"
              title="Programmatic signal score: filler density, lexical density, compression ratio, speaking pace, sponsor presence."
            >
              <span>Signals</span>
              <span className="text-[var(--ink-soft)]">{video.signalScore}</span>
            </span>
          )}
          {typeof video.valueScore === 'number' && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[0.6rem] font-medium uppercase tracking-wider text-[var(--ink-muted)]"
              title="LLM verdict score: model's contextual 'is this worth your time' judgement."
            >
              <span>LLM</span>
              <span className="text-[var(--ink-soft)]">{video.valueScore}</span>
            </span>
          )}
        </div>
      </div>
      <p className="mt-3 text-base font-medium leading-relaxed text-[var(--ink)]">
        {video.verdictSummary}
      </p>
      {video.verdictReason && (
        <p className="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
          {video.verdictReason}
        </p>
      )}
      <div className="mt-4 flex items-center justify-between gap-3">
        {error ? (
          <p className="text-xs text-destructive">{error}</p>
        ) : (
          <span className="text-[0.7rem] text-[var(--ink-muted)]">
            Re-rates only the verdict, not the full summary.
          </span>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleRegenerate}
          disabled={running}
        >
          {running ? 'Regenerating…' : 'Regenerate verdict'}
        </Button>
      </div>
    </section>
  );
}
