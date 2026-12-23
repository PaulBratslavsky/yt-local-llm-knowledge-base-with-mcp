import { Link } from '@tanstack/react-router';
import { Button } from '#/components/ui/button';
import {
DIGEST_MAX_VIDEOS,
DIGEST_MIN_VIDEOS,
} from '#/lib/services/digest-shared';


export function DigestSelectionBar({
  count,
  onCancel,
  onSubmit,
}: Readonly<{
  count: number;
  onCancel: () => void;
  onSubmit: () => void;
}>) {
  const canSubmit = count >= DIGEST_MIN_VIDEOS;
  return (
    <div
      role="toolbar"
      aria-label="Digest selection"
      className="fixed inset-x-0 bottom-6 z-20 mx-auto flex w-[min(92vw,600px)] items-center justify-between gap-3 rounded-full border border-[var(--line)] bg-[var(--card)] px-4 py-2.5 shadow-[0_8px_24px_rgba(9,9,11,0.12)]"
    >
      <div className="flex items-center gap-2 text-sm text-[var(--ink)]">
        <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-[var(--accent)] px-2 text-xs font-semibold text-white">
          {count}
        </span>
        <span className="text-[var(--ink-muted)]">
          of {DIGEST_MAX_VIDEOS} selected
        </span>
      </div>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" onClick={onSubmit} disabled={!canSubmit}>
          Create digest →
        </Button>
      </div>
    </div>
  );
}

export function SearchBar({
  q,
  tag,
  mode,
}: Readonly<{ q: string; tag?: string; mode: 'keyword' | 'semantic' }>) {
  return (
    <form method="get" action="/feed" className="mb-6 grid gap-2">
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder={
            mode === 'semantic'
              ? 'Describe what you\'re looking for…'
              : 'Search titles, channels, captions…'
          }
          className="h-10 min-w-0 flex-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-4 text-sm text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--line-strong)] focus:outline-none"
        />
        {tag && <input type="hidden" name="tag" value={tag} />}
        <Button type="submit" size="pill">
          Search
        </Button>
      </div>
      <SearchModeToggle mode={mode} />
    </form>
  );
}

export function SearchModeToggle({ mode }: Readonly<{ mode: 'keyword' | 'semantic' }>) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--ink-muted)]">
      <span>Mode:</span>
      <label className="inline-flex cursor-pointer items-center gap-1">
        <input
          type="radio"
          name="mode"
          value="keyword"
          defaultChecked={mode === 'keyword'}
          className="accent-[var(--accent)]"
        />
        <span>Keyword</span>
      </label>
      <label className="inline-flex cursor-pointer items-center gap-1">
        <input
          type="radio"
          name="mode"
          value="semantic"
          defaultChecked={mode === 'semantic'}
          className="accent-[var(--accent)]"
        />
        <span>
          Semantic{' '}
          <span className="text-[var(--ink-muted)]">
            (embeddings · meaning-based)
          </span>
        </span>
      </label>
    </div>
  );
}

export function ActiveTagPill({ tag }: Readonly<{ tag: string }>) {
  return (
    <div className="mb-5 flex items-center gap-2 text-sm text-[var(--ink-muted)]">
      Filtered by
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-3 py-1 text-xs font-medium text-[var(--ink)]">
        #{tag}
        <Link
          to="/feed"
          search={{}}
          aria-label="Clear tag filter"
          className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--line)]"
        >
          ×
        </Link>
      </span>
    </div>
  );
}

export function Pagination({
  currentPage,
  pageCount,
  q,
  tag,
  mode,
  sort,
  minScore,
}: Readonly<{
  currentPage: number;
  pageCount: number;
  q?: string;
  tag?: string;
  mode?: 'keyword' | 'semantic';
  sort?: 'recent' | 'score';
  minScore?: number;
}>) {
  if (pageCount <= 1) return null;
  const prev = Math.max(1, currentPage - 1);
  const next = Math.min(pageCount, currentPage + 1);

  // Preserve every URL-state knob across page changes. Previously this
  // dropped `mode` and `sort`, which silently reset the user's filter
  // when they hit Next.
  const baseSearch = { q, tag, mode, sort, minScore };

  return (
    <nav className="mt-10 flex items-center justify-center gap-3" aria-label="Pagination">
      <Button asChild size="pill" variant="outline" disabled={currentPage === 1}>
        <Link to="/feed" search={{ ...baseSearch, page: prev }}>
          ← Prev
        </Link>
      </Button>
      <span className="text-sm font-medium text-[var(--ink-muted)]">
        {currentPage} / {pageCount}
      </span>
      <Button asChild size="pill" variant="outline" disabled={currentPage === pageCount}>
        <Link to="/feed" search={{ ...baseSearch, page: next }}>
          Next →
        </Link>
      </Button>
    </nav>
  );
}

export function EmptyFeed({
  q,
  tag,
  mode,
  minScore,
}: Readonly<{
  q?: string;
  tag?: string;
  mode: 'keyword' | 'semantic';
  minScore?: number;
}>) {
  const scoreFiltered = typeof minScore === 'number' && minScore > 0;
  const filtered = Boolean(q || tag) || scoreFiltered;
  const semanticEmpty = mode === 'semantic' && Boolean(q);
  return (
    <section className="mx-auto max-w-lg rounded-2xl border border-[var(--line)] bg-[var(--card)] p-10 text-center">
      <p className="text-xs font-medium uppercase tracking-wide text-[var(--ink-muted)]">
        {filtered ? 'No matches' : 'Nothing here yet'}
      </p>
      <h2 className="display-title mt-2 text-3xl text-[var(--ink)]">
        {filtered ? 'Try a different search.' : 'Share the first video.'}
      </h2>
      <p className="mt-3 text-sm text-[var(--ink-soft)]">
        {semanticEmpty
          ? 'Nothing in the library clears the similarity threshold. Try different wording, or switch to keyword mode.'
          : scoreFiltered && !q && !tag
            ? `No videos scoring at least ${minScore}. Lower the threshold or add more videos.`
            : filtered
              ? 'Or clear the filter to see everything.'
              : 'Paste a YouTube URL to seed the knowledge base. The AI summary runs in the background.'}
      </p>
      <div className="mt-6 flex justify-center gap-2">
        {filtered ? (
          <Button asChild size="pill" variant="outline">
            <Link to="/feed" search={{}}>
              Clear filters
            </Link>
          </Button>
        ) : (
          <Button asChild size="pill">
            <Link to="/new-post">Share a video</Link>
          </Button>
        )}
      </div>
    </section>
  );
}

// Shared chip styling for the header toggle groups. Extracted because
// MinScoreFilter and SortToggle below are visually identical chip
// groups — keeping the styles in one place ensures they don't drift.
//
// `focus-visible` (not `focus`) so mouse clicks don't leave a stuck
// ring; only keyboard-driven focus shows it. Tabbable users get a
// clear accent ring, mouse users get the existing hover behavior.
export const CHIP_BASE =
  'rounded-full px-2.5 py-0.5 text-[0.7rem] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]';
export const CHIP_INACTIVE = `${CHIP_BASE} border border-transparent font-medium text-[var(--ink-muted)] hover:text-[var(--ink)]`;
export const CHIP_ACTIVE = `${CHIP_BASE} border border-[var(--line)] bg-[var(--card)] font-semibold text-[var(--ink)]`;

// Three-preset chip group for the minimum Content score filter. State
// lives in the URL (`?minScore=…`) so links/refreshes preserve it.
// Changing the threshold resets the page so the user always lands on
// the first page of the new filtered set rather than (e.g.) page 4 of
// what may now be a 2-page result.
//
// Why presets instead of a slider: practical bands cluster at a few
// values (anything / decent / high), and chips give the same
// information density as the SortToggle next to it without adding a
// drag interaction. Easy to add a slider later if calibration work
// reveals more useful thresholds.
export function MinScoreFilter({ current }: Readonly<{ current: number }>) {
  const isActive = (val: number) => current === val;
  return (
    <div className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] p-0.5">
      <span className="px-2 text-[0.65rem] uppercase tracking-wider text-[var(--ink-muted)]">
        Score
      </span>
      <Link
        to="/feed"
        // 'undefined' clears the URL param entirely.
        search={(prev) => ({ ...prev, minScore: undefined, page: undefined })}
        className={isActive(0) ? CHIP_ACTIVE : CHIP_INACTIVE}
        title="No filter"
      >
        All
      </Link>
      <Link
        to="/feed"
        search={(prev) => ({ ...prev, minScore: 50, page: undefined })}
        className={isActive(50) ? CHIP_ACTIVE : CHIP_INACTIVE}
        title="Hide videos scoring under 50"
      >
        50+
      </Link>
      <Link
        to="/feed"
        search={(prev) => ({ ...prev, minScore: 70, page: undefined })}
        className={isActive(70) ? CHIP_ACTIVE : CHIP_INACTIVE}
        title="Hide videos scoring under 70"
      >
        70+
      </Link>
    </div>
  );
}

// Two-pill toggle for the feed sort. State lives in the URL (`?sort=…`)
// so links / refreshes preserve the choice. Switching sort resets to
// page 1, since "page 5 by recency" doesn't map to "page 5 by score."
export function SortToggle({ current }: Readonly<{ current: 'recent' | 'score' }>) {
  return (
    <div className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] p-0.5">
      <span className="px-2 text-[0.65rem] uppercase tracking-wider text-[var(--ink-muted)]">
        Sort
      </span>
      <Link
        to="/feed"
        search={(prev) => ({ ...prev, sort: undefined, page: undefined })}
        className={current === 'recent' ? CHIP_ACTIVE : CHIP_INACTIVE}
        title="Newest first"
      >
        Recent
      </Link>
      <Link
        to="/feed"
        search={(prev) => ({ ...prev, sort: 'score' as const, page: undefined })}
        className={current === 'score' ? CHIP_ACTIVE : CHIP_INACTIVE}
        title="Highest content score first"
      >
        Score
      </Link>
    </div>
  );
}
