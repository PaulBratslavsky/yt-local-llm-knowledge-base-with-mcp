import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '#/components/ui/button';
import { DigestChat } from '#/components/DigestChat';
import {
type SavedDigestRef
} from '#/lib/services/digest-article';
import {
saveDigest,regenerateDigest
} from '#/data/server-functions/digests';
import type { StrapiDigest } from '#/lib/services/digests';
import type { Digest } from '#/lib/services/digest';
import { resolveVideoTitle,type DigestSourceVideo } from '#/lib/services/digest-shared';
import type { StrapiVideo } from '#/lib/services/videos';
import { settle } from '#/lib/settle';
import { DigestArticleView } from './DigestArticle';


export function DigestReport({
  initialDigest,
  initialVideos,
  initialSavedDigest,
}: Readonly<{
  initialDigest: Digest;
  initialVideos: StrapiVideo[];
  initialSavedDigest: StrapiDigest | null;
}>) {
  // Seeded from the loader; Regenerate replaces it in place with a fresh
  // synthesis, which Save then upserts over the saved row.
  const [digest, setDigest] = useState(initialDigest);
  const [videos, setVideos] = useState(initialVideos);
  const onRegenerated = (next: Digest, nextVideos: StrapiVideo[]) => {
    setDigest(next);
    setVideos(nextVideos);
  };
  const sources: DigestSourceVideo[] = videos.map((v) => ({
    documentId: v.documentId,
    youtubeVideoId: v.youtubeVideoId,
    videoTitle: v.videoTitle,
    videoAuthor: v.videoAuthor,
    videoThumbnailUrl: v.videoThumbnailUrl,
  }));

  // Which view is currently active.
  const [view, setView] = useState<'digest' | 'article'>('digest');

  // Article + saved-row state seeded from the loader. Loader already
  // checked for a cached digest — if one exists, `initialSavedDigest`
  // carries it and its articleMarkdown (if present) seeds `article` so
  // the Article tab renders cached without regenerating.
  // Only what the page uses: whether a saved row exists, and its article.
  // A full StrapiDigest from the loader satisfies this; a save tells us
  // just these two fields, and claiming the rest was the lie behind the
  // `{} as StrapiDigest` casts.
  const [savedDigest, setSavedDigest] = useState<SavedDigestRef | null>(
    initialSavedDigest,
  );
  const [article, setArticle] = useState<string | null>(
    initialSavedDigest?.articleMarkdown ?? null,
  );

  return (
    <main className="min-h-[calc(100vh-4rem)]">
      {/* 6fr/4fr split mirroring the learn page. Left column holds the
          synthesized report, right aside holds the cross-video chat pinned
          while the left column scrolls. Both extend edge-to-edge on lg+. */}
      <div className="grid min-h-[calc(100vh-4rem)] lg:grid-cols-[6fr_4fr] lg:items-stretch">
        <div className="min-w-0 bg-[var(--bg-subtle)] px-6 py-10 sm:px-10 sm:py-14 lg:px-14">
          <DigestViewTabs active={view} onChange={setView} />

          {view === 'article' ? (
            <DigestArticleView
              digest={digest}
              videos={videos}
              article={article}
              onArticleGenerated={setArticle}
              onSaved={setSavedDigest}
            />
          ) : (
            <DigestStructuredView
              digest={digest}
              sources={sources}
              videos={videos}
              article={article}
              savedDigest={savedDigest}
              onSaved={setSavedDigest}
              onRegenerated={onRegenerated}
            />
          )}
        </div>

        <aside className="flex min-h-0 flex-col bg-[var(--card)] lg:sticky lg:top-16 lg:max-h-[calc(100vh-4rem)] lg:border-l lg:border-[var(--line)]">
          <DigestChat
            videos={videos}
            className="min-h-[480px] flex-1 px-6 py-6 sm:px-8"
          />
        </aside>
      </div>
    </main>
  );
}

export function DigestViewTabs({
  active,
  onChange,
}: Readonly<{
  active: 'digest' | 'article';
  onChange: (v: 'digest' | 'article') => void;
}>) {
  const tabClass = (isActive: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
      isActive
        ? 'border-[var(--line)] bg-[var(--card)] text-[var(--ink-muted)]'
        : 'border-transparent bg-transparent text-[var(--ink-muted)] hover:border-[var(--line)] hover:bg-[var(--card)] hover:text-[var(--ink)]'
    }`;
  return (
    <div className="mb-8 inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] p-0.5">
      <button
        type="button"
        onClick={() => onChange('digest')}
        className={tabClass(active === 'digest')}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            active === 'digest' ? 'bg-[var(--accent)]' : 'bg-[var(--ink-muted)]/30'
          }`}
        />
        Digest
      </button>
      <button
        type="button"
        onClick={() => onChange('article')}
        className={tabClass(active === 'article')}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            active === 'article' ? 'bg-[var(--accent)]' : 'bg-[var(--ink-muted)]/30'
          }`}
        />
        Article
      </button>
    </div>
  );
}

export function DigestStructuredView({
  digest,
  sources,
  videos,
  article,
  savedDigest,
  onSaved,
  onRegenerated,
}: Readonly<{
  onRegenerated: (digest: Digest, videos: StrapiVideo[]) => void;
  digest: Digest;
  sources: DigestSourceVideo[];
  videos: StrapiVideo[];
  /** Markdown article for these videos if already generated — included on
   * save so we don't lose it. Null when the user hasn't opened the Article
   * tab yet and no saved row had one cached. */
  article: string | null;
  savedDigest: SavedDigestRef | null;
  onSaved: (saved: SavedDigestRef | null) => void;
}>) {
  return (
    <>
      <header className="mb-10">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--card)] px-3 py-1 text-xs font-medium text-[var(--ink-muted)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
            Cross-video digest
          </span>
          <h1 className="display-title mt-5 text-3xl leading-[1.1] text-[var(--ink)] sm:text-5xl">
            {digest.title}
          </h1>
          <p className="mt-4 text-base leading-relaxed text-[var(--ink-soft)] sm:text-lg">
            {digest.description}
          </p>
          <SourceChips videos={sources} />
        </header>

        <section className="mb-10 rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-5 sm:p-6">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
            Bottom line
          </h2>
          <p className="mt-3 text-base leading-relaxed text-[var(--ink)]">
            {digest.bottomLine}
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            Overall theme
          </h2>
          <p className="mt-4 text-base leading-relaxed text-[var(--ink-soft)] whitespace-pre-line">
            {digest.overallTheme}
          </p>
        </section>

        {digest.sharedThemes.length > 0 && (
          <section className="mb-10">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Shared themes
            </h2>
            <div className="mt-4 grid gap-5">
              {digest.sharedThemes.map((t, i) => (
                <ThemeBlock
                  key={`theme-${i}`}
                  title={t.title}
                  body={t.body}
                  videoTitles={t.videoTitles}
                  sources={sources}
                />
              ))}
            </div>
          </section>
        )}

        {digest.uniqueInsights.length > 0 && (
          <section className="mb-10">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Unique contributions
            </h2>
            <div className="mt-4 overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)]">
              {digest.uniqueInsights.map((u, i) => {
                const match = resolveVideoTitle(u.videoTitle, sources);
                return (
                  <div
                    key={`insight-${i}`}
                    className={`grid gap-2 p-5 sm:grid-cols-[200px_1fr] sm:gap-6 ${
                      i > 0 ? 'border-t border-[var(--line)]' : ''
                    }`}
                  >
                    <div className="text-sm font-medium text-[var(--ink)]">
                      {match ? (
                        <Link
                          to="/learn/$videoId"
                          params={{ videoId: match.youtubeVideoId }}
                          className="hover:underline"
                        >
                          {match.videoTitle ?? u.videoTitle}
                        </Link>
                      ) : (
                        u.videoTitle
                      )}
                    </div>
                    <p className="text-sm leading-relaxed text-[var(--ink-soft)]">
                      {u.insight}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {digest.contradictions.length > 0 && (
          <section className="mb-10">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Where they disagree
            </h2>
            <div className="mt-4 grid gap-5">
              {digest.contradictions.map((c, i) => (
                <div
                  key={`contradiction-${i}`}
                  className="rounded-2xl border border-amber-500/20 bg-amber-500/5 p-5"
                >
                  <h3 className="text-base font-semibold text-[var(--ink)]">
                    {c.topic}
                  </h3>
                  <div className="mt-3 grid gap-3">
                    {c.positions.map((p, j) => {
                      const match = resolveVideoTitle(p.videoTitle, sources);
                      return (
                        <div key={`pos-${i}-${j}`} className="text-sm">
                          <div className="font-medium text-[var(--ink)]">
                            {match ? (
                              <Link
                                to="/learn/$videoId"
                                params={{ videoId: match.youtubeVideoId }}
                                className="hover:underline"
                              >
                                {match.videoTitle ?? p.videoTitle}
                              </Link>
                            ) : (
                              p.videoTitle
                            )}
                          </div>
                          <p className="mt-1 leading-relaxed text-[var(--ink-soft)]">
                            {p.stance}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {digest.viewingOrder.length > 0 && (
          <section className="mb-10">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Suggested viewing order
            </h2>
            <ol className="mt-4 grid gap-3">
              {digest.viewingOrder.map((v, i) => {
                const match = resolveVideoTitle(v.videoTitle, sources);
                return (
                  <li
                    key={`order-${i}`}
                    className="flex gap-4 rounded-xl border border-[var(--line)] bg-[var(--card)] p-4"
                  >
                    <span className="text-lg font-semibold text-[var(--ink-muted)]">
                      {i + 1}.
                    </span>
                    <div>
                      <div className="text-sm font-medium text-[var(--ink)]">
                        {match ? (
                          <Link
                            to="/learn/$videoId"
                            params={{ videoId: match.youtubeVideoId }}
                            className="hover:underline"
                          >
                            {match.videoTitle ?? v.videoTitle}
                          </Link>
                        ) : (
                          v.videoTitle
                        )}
                      </div>
                      <p className="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
                        {v.why}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        <section className="mb-10">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            Source videos
          </h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {videos.map((v) => (
              <Link
                key={v.documentId}
                to="/learn/$videoId"
                params={{ videoId: v.youtubeVideoId }}
                className="flex gap-3 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 transition hover:border-[var(--line-strong)]"
              >
                {v.videoThumbnailUrl && (
                  <img
                    src={v.videoThumbnailUrl}
                    alt=""
                    className="h-16 w-28 shrink-0 rounded-md object-cover"
                  />
                )}
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-[var(--ink)]">
                    {v.videoTitle ?? v.youtubeVideoId}
                  </div>
                  {v.videoAuthor && (
                    <div className="truncate text-xs text-[var(--ink-muted)]">
                      {v.videoAuthor}
                    </div>
                  )}
                </div>
              </Link>
            ))}
          </div>
        </section>

      <DigestActionBar
        digest={digest}
        videos={videos}
        article={article}
        savedDigest={savedDigest}
        onSaved={onSaved}
        onRegenerated={onRegenerated}
      />
    </>
  );
}

export function SourceChips({
  videos,
}: Readonly<{ videos: DigestSourceVideo[] }>) {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <span className="text-xs text-[var(--ink-muted)]">
        Based on {videos.length} videos:
      </span>
      {videos.map((v) => (
        <Link
          key={v.documentId}
          to="/learn/$videoId"
          params={{ videoId: v.youtubeVideoId }}
          className="inline-flex max-w-[200px] items-center rounded-full border border-[var(--line)] bg-[var(--card)] px-2.5 py-0.5 text-[0.65rem] font-medium text-[var(--ink-muted)] transition hover:border-[var(--line-strong)] hover:text-[var(--ink)]"
        >
          <span className="truncate">{v.videoTitle ?? v.youtubeVideoId}</span>
        </Link>
      ))}
    </div>
  );
}

export function ThemeBlock({
  title,
  body,
  videoTitles,
  sources,
}: Readonly<{
  title: string;
  body: string;
  videoTitles: string[];
  sources: DigestSourceVideo[];
}>) {
  const matches = videoTitles
    .map((t) => resolveVideoTitle(t, sources))
    .filter((v): v is DigestSourceVideo => v !== null);
  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
      <h3 className="text-base font-semibold leading-snug text-[var(--ink)]">
        {title}
      </h3>
      <p className="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
        {body}
      </p>
      {matches.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-xs text-[var(--ink-muted)]">Covered in:</span>
          {matches.map((m) => (
            <Link
              key={m.documentId}
              to="/learn/$videoId"
              params={{ videoId: m.youtubeVideoId }}
              className="inline-flex max-w-[180px] items-center rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[0.65rem] font-medium text-[var(--ink-muted)] transition hover:border-[var(--line-strong)] hover:text-[var(--ink)]"
            >
              <span className="truncate">{m.videoTitle ?? m.youtubeVideoId}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// Actions: copy the digest as markdown, save to the Digest collection
// (one row per unique video set, upserted by videoSetKey so re-saving the
// same selection updates in place), or regenerate (a fresh synthesis that
// bypasses the saved digest; nothing is written until Save).
export function DigestActionBar({
  digest,
  videos,
  article,
  savedDigest,
  onSaved,
  onRegenerated,
}: Readonly<{
  digest: Digest;
  videos: StrapiVideo[];
  article: string | null;
  savedDigest: SavedDigestRef | null;
  onSaved: (saved: SavedDigestRef | null) => void;
  onRegenerated: (digest: Digest, videos: StrapiVideo[]) => void;
}>) {
  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  const markdown = digestToMarkdown(digest);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setSaveMsg(null);
    const res = await settle(saveDigest({
      data: {
        digest,
        youtubeVideoIds: videos.map((v) => v.youtubeVideoId),
        articleMarkdown: article ?? undefined,
      },
    }));
    setSaving(false);
    if (res.status === 'ok') {
      setSaveMsg(res.created ? 'Saved.' : 'Updated saved digest.');
      // Optimistic: mark the row as saved so the button label flips
      // without waiting for a re-fetch.
      onSaved({
        documentId: res.digestDocumentId,
        articleMarkdown: article ?? savedDigest?.articleMarkdown ?? null,
      });
      window.setTimeout(() => setSaveMsg(null), 2500);
    } else {
      setSaveMsg(`Save failed: ${res.error}`);
    }
  };

  const regenerate = async () => {
    if (regenerating) return;
    const ok = window.confirm(
      savedDigest
        ? 'Regenerate this digest? It re-runs the model (usually 5–15 seconds). The saved copy changes only if you save the new one.'
        : 'Regenerate this digest? It re-runs the model (usually 5–15 seconds).',
    );
    if (!ok) return;
    setRegenerating(true);
    setSaveMsg(null);
    const res = await settle(
      regenerateDigest({ data: { videoIds: videos.map((v) => v.youtubeVideoId) } }),
    );
    setRegenerating(false);
    if (res.status === 'ok') {
      onRegenerated(res.digest, res.videos);
      setSaveMsg(savedDigest ? 'Regenerated. Save to replace the saved digest.' : 'Regenerated.');
    } else {
      setSaveMsg(`Regenerate failed: ${res.error}`);
    }
  };

  const saveLabel = saving
    ? 'Saving…'
    : savedDigest
      ? 'Update saved digest'
      : 'Save digest';

  return (
    <section className="sticky bottom-4 z-10 mt-4 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-[0_4px_16px_rgba(9,9,11,0.06)]">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={copy}>
          {copied ? 'Copied' : 'Copy markdown'}
        </Button>
        <Button variant="outline" size="sm" onClick={save} disabled={saving}>
          {saveLabel}
        </Button>
        <Button variant="outline" size="sm" onClick={regenerate} disabled={regenerating}>
          {regenerating ? 'Regenerating…' : 'Regenerate'}
        </Button>
        {saveMsg && (
          <span className="text-xs text-[var(--ink-muted)]">{saveMsg}</span>
        )}
      </div>
    </section>
  );
}

// =============================================================================
// Markdown serialization — used by Copy and Save-as-note actions
// =============================================================================

export function digestToMarkdown(d: Digest): string {
  const lines: string[] = [];
  lines.push(`# ${d.title}`);
  lines.push('');
  lines.push(`_${d.description}_`);
  lines.push('');
  lines.push('## Bottom line');
  lines.push('');
  lines.push(d.bottomLine);
  lines.push('');
  lines.push('## Overall theme');
  lines.push('');
  lines.push(d.overallTheme);
  lines.push('');

  if (d.sharedThemes.length > 0) {
    lines.push('## Shared themes');
    lines.push('');
    for (const t of d.sharedThemes) {
      lines.push(`### ${t.title}`);
      lines.push('');
      lines.push(t.body);
      if (t.videoTitles.length > 0) {
        lines.push('');
        lines.push(`_Covered in: ${t.videoTitles.join(', ')}_`);
      }
      lines.push('');
    }
  }

  if (d.uniqueInsights.length > 0) {
    lines.push('## Unique contributions');
    lines.push('');
    for (const u of d.uniqueInsights) {
      lines.push(`- **${u.videoTitle}**: ${u.insight}`);
    }
    lines.push('');
  }

  if (d.contradictions.length > 0) {
    lines.push('## Where they disagree');
    lines.push('');
    for (const c of d.contradictions) {
      lines.push(`### ${c.topic}`);
      lines.push('');
      for (const p of c.positions) {
        lines.push(`- **${p.videoTitle}**: ${p.stance}`);
      }
      lines.push('');
    }
  }

  if (d.viewingOrder.length > 0) {
    lines.push('## Suggested viewing order');
    lines.push('');
    d.viewingOrder.forEach((v, i) => {
      lines.push(`${i + 1}. **${v.videoTitle}** — ${v.why}`);
    });
    lines.push('');
  }

  return lines.join('\n');
}
