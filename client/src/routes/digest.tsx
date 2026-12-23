import { createFileRoute,Link } from '@tanstack/react-router';
import { z } from 'zod';
import { Button } from '#/components/ui/button';
import { BackendErrorPanel } from '#/components/BackendErrorPanel';
import {
loadDigest,type LoadDigestResult
} from '#/data/server-functions/digests';

// The digest is ephemeral — no DB row. URL encodes the selection as
// `?videos=id1,id2,...`; the loader synthesizes the report on every visit.
// Refresh / share link = re-run the synthesis against whatever the videos
// currently contain.

import { DigestReport } from '#/components/digest/DigestReport';

const DigestSearchSchema = z.object({
  videos: z.string().min(1).max(400),
});

export const Route = createFileRoute('/digest')({
  validateSearch: DigestSearchSchema,
  // Loader starts Ollama work (generation trigger / digest synthesis): never on hover (M-15).
  preload: false,
  loaderDeps: ({ search }) => ({ videos: search.videos }),
  loader: async ({ deps }): Promise<LoadDigestResult> => {
    const videoIds = deps.videos
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    // loadDigest: cache-first. Checks for a saved digest matching this
    // video set and short-circuits to the persisted structured data when
    // found; falls back to a fresh LLM synthesis on miss.
    return await loadDigest({ data: { videoIds } });
  },
  component: DigestPage,
  pendingComponent: DigestPending,
  head: () => ({ meta: [{ title: 'Digest · YT Knowledge Base' }] }),
});

function DigestPending() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-20 text-center">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--card)] px-3 py-1 text-xs font-medium text-[var(--ink-muted)]">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
        Synthesizing
      </span>
      <h1 className="display-title mt-6 text-3xl text-[var(--ink)] sm:text-4xl">
        Building your digest…
      </h1>
      <p className="mt-4 text-sm leading-relaxed text-[var(--ink-muted)]">
        Reading across the selected videos and pulling out shared themes,
        unique insights, and any contradictions. Usually 5–15 seconds.
      </p>
    </main>
  );
}

function DigestPage() {
  const result = Route.useLoaderData();

  if (result.status === 'error') {
    // One dialect for backend failures, with the Retry that re-runs the
    // loader — this used to be a bespoke card whose only way out was
    // "Back to feed" (ADR-0007).
    return (
      <main className="mx-auto max-w-3xl px-6 py-20">
        <BackendErrorPanel message={result.error} />
        <div className="mt-8 flex justify-center">
          <Link to="/feed">
            <Button variant="outline">Back to feed</Button>
          </Link>
        </div>
      </main>
    );
  }

  return (
    <DigestReport
      // A new video set is a new report: reset its state rather than keep
      // the previous selection's saved row and article (the state is only
      // seeded from the loader on mount).
      key={result.videos.map((v) => v.youtubeVideoId).join(',')}
      initialDigest={result.digest}
      initialVideos={result.videos}
      initialSavedDigest={result.savedDigest}
    />
  );
}
