import { useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { BackendErrorPanel } from '#/components/BackendErrorPanel';
import { z } from 'zod';
import { VideoChat } from '#/components/VideoChat';
import { ViewTabs } from '#/components/ViewTabs';
import { ReadablePane } from '#/components/ReadablePane';
import { NotesPane } from '#/components/NotesPane';
import { TranscriptPane } from '#/components/TranscriptPane';
import { PlayerProvider,YouTubePlayer } from '#/components/player';
import { usePollingInvalidation } from '#/lib/hooks/use-polling-invalidation';
import {
getGenerationProgress,
getVideoByVideoId,triggerSummaryGeneration,type GenerationProgress
} from '#/data/server-functions/videos';
import type { StrapiVideo } from '#/lib/services/videos';

import { SummaryContent } from '#/components/learn/SummaryContent';
import { FailedState,PendingState,UnsharedState } from '#/components/learn/GenerationStates';

// The learn page loads by videoId (the YouTube id in the URL). There are
// four possible states:
//   1. Video row doesn't exist yet → user hasn't shared this video. Prompt
//      to share.
//   2. Row exists, summaryStatus === 'generated' → render everything.
//   3. Row exists, summaryStatus === 'pending' → show the pending UI and
//      poll every 3s. Auto-trigger a fallback generation if it's been
//      pending too long (handled by triggerSummaryGeneration's dedupe).
//   4. Row exists, summaryStatus === 'failed' → show the error state with
//      retry.
type LoaderData =
  | { status: 'ready'; video: StrapiVideo }
  | { status: 'pending'; video: StrapiVideo; progress: GenerationProgress }
  | { status: 'failed'; video: StrapiVideo; error?: string }
  | { status: 'unshared' }
  // Distinct from `unshared`: row lookup itself failed because Strapi
  // is unreachable. Without this, a dead backend looked identical to
  // "you haven't shared this video yet" — confusing the user.
  | { status: 'backend-error'; error: string };

// View the left pane is showing.
//   `summary` = structured summary (sections, takeaways, verdict).
//   `read`    = long-form article version.
//   `notes`   = saved notes for this video (chat summaries, MCP entries, manual).
// `t` = optional start-at-second deep link. Populated by moment-search
// results and the future "jump to this moment" chips. Baked into the
// iframe `start` param so YouTube seeks + autoplays without us needing
// to wait for the player's postMessage channel to come up.
const LearnSearchSchema = z.object({
  view: z.enum(['summary', 'read', 'notes', 'transcript']).optional(),
  t: z.number().int().min(0).max(86400).optional(),
});

export const Route = createFileRoute('/learn/$videoId')({
  validateSearch: LearnSearchSchema,
  // Loader starts Ollama work (generation trigger / digest synthesis): never on hover (M-15).
  preload: false,
  loader: async ({ params }): Promise<LoaderData> => {
    const lookup = await getVideoByVideoId({ data: { videoId: params.videoId } });
    if (lookup.error) return { status: 'backend-error', error: lookup.error };
    const video = lookup.video;
    if (!video) return { status: 'unshared' };
    if (video.summaryStatus === 'generated') return { status: 'ready', video };
    if (video.summaryStatus === 'failed') return { status: 'failed', video };

    // Still pending — nudge the background job (no-op if already running).
    // If the trigger reports a recent in-memory failure, the DB row is stale
    // (bg job threw before it could mark the row failed). Surface the error
    // so the UI doesn't poll forever.
    const trigger = await triggerSummaryGeneration({ data: { videoId: params.videoId } });
    if (trigger.status === 'error') {
      return { status: 'failed', video, error: trigger.error };
    }
    const progress = await getGenerationProgress({ data: { videoId: params.videoId } });
    return { status: 'pending', video, progress };
  },
  component: LearnPage,
  head: ({ loaderData }) => {
    if (loaderData?.status === 'ready') {
      const v = loaderData.video;
      return {
        meta: [
          { title: `${v.summaryTitle ?? v.videoTitle ?? 'Summary'} · YT Knowledge Base` },
          ...(v.summaryDescription
            ? [{ name: 'description', content: v.summaryDescription }]
            : []),
        ],
      };
    }
    return { meta: [{ title: 'Summary · YT Knowledge Base' }] };
  },
});

function LearnPage() {
  const data = Route.useLoaderData();
  const { videoId } = Route.useParams();

  const { capReached } = usePollingInvalidation(data.status === 'pending', { refreshOnFocus: true });

  if (data.status === 'backend-error') {
    return (
      <main className="flex min-h-[60vh] items-center justify-center px-6 py-14 sm:px-10">
        <BackendErrorPanel message={data.error} />
      </main>
    );
  }
  if (data.status === 'unshared') return <UnsharedState videoId={videoId} />;
  if (data.status === 'pending')
    return <PendingState videoId={videoId} progress={data.progress} pollStopped={capReached} />;
  if (data.status === 'failed') return <FailedState video={data.video} error={data.error} />;
  return <SummaryView video={data.video} videoId={videoId} />;
}

function SummaryView({
  video,
  videoId,
}: Readonly<{ video: StrapiVideo; videoId: string }>) {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const view = search.view ?? 'summary';
  const setView = (next: 'summary' | 'read' | 'notes' | 'transcript') => {
    // Preserve `t` across view changes — stripping it would mutate the
    // player's start offset and force a reload. User changes tabs after
    // landing at a moment; the video should keep playing uninterrupted.
    void navigate({
      search: {
        view: next === 'summary' ? undefined : next,
        t: search.t,
      },
    });
  };
  // Bumped when VideoChat saves a note, so NotesPane refetches without
  // needing its own event wiring or a page reload.
  const [notesRefreshKey, setNotesRefreshKey] = useState(0);

  return (
    <PlayerProvider>
      {/* On lg+ the page itself doesn't scroll — `<main>` is taken out
          of body flow with `lg:fixed`, anchored from just-below-the-
          header (`top-16`) to the viewport bottom. Body's height stops
          at the header, so the whole page can never scroll. Each
          column scrolls inside its own container with `overscroll-
          contain` so wheel events don't chain. Mobile (under `lg`)
          falls back to stacked, page-level scroll via `min-h-`.

          Why `fixed` rather than `h-[calc(100vh-...)]`: the latter
          requires nailing the header's exact pixel height (incl. its
          `border-b`), and any 1-pixel overflow puts a scrollbar back
          on the page. `fixed` sidesteps the math entirely. */}
      <main className="min-h-[calc(100dvh-4rem)] lg:fixed lg:inset-x-0 lg:bottom-0 lg:top-16 lg:min-h-0 lg:overflow-hidden">
        <div className="grid min-h-[calc(100dvh-4rem)] lg:h-full lg:min-h-0 lg:grid-cols-[6fr_4fr]">
          <div className="min-w-0 bg-[var(--bg-subtle)] px-6 py-10 sm:px-10 sm:py-14 lg:overflow-y-auto lg:overscroll-contain lg:px-14">
            <div className="mb-6">
              <ViewTabs
                active={view}
                tabs={[
                  { id: 'summary', label: 'Summary' },
                  { id: 'read', label: 'Read' },
                  { id: 'notes', label: 'Notes' },
                  { id: 'transcript', label: 'Transcript' },
                ]}
                onChange={setView}
              />
            </div>

            {view === 'read' ? (
              <ReadablePane video={video} />
            ) : view === 'notes' ? (
              <NotesPane
                videoDocumentId={video.documentId}
                videoYoutubeId={video.youtubeVideoId}
                refreshKey={notesRefreshKey}
              />
            ) : view === 'transcript' ? (
              <TranscriptPane video={video} />
            ) : (
              <SummaryContent video={video} />
            )}
          </div>

          {/* Right column — video pinned at top, chat scrolls internally
              below it. The aside fills the grid cell (no `sticky` needed
              since the page itself is height-locked on lg+). */}
          <aside className="flex min-h-0 min-w-0 flex-col bg-[var(--card)] lg:overscroll-contain lg:border-l lg:border-[var(--line)]">
            <div className="bg-black">
              <div className="relative aspect-video w-full">
                <YouTubePlayer
                  videoId={videoId}
                  startSec={search.t}
                  className="absolute inset-0 h-full w-full"
                />
              </div>
            </div>
            <VideoChat
              videoId={videoId}
              onNoteCreated={() => setNotesRefreshKey((k) => k + 1)}
              className="min-h-[360px] flex-1 px-6 py-6 sm:px-8"
            />
          </aside>
        </div>
      </main>
    </PlayerProvider>
  );
}
