import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button } from '#/components/ui/button';
import { generateDigestArticle } from '#/data/server-functions/digest';
import {
generateAndSaveDigestArticle,
type SavedDigestRef,
} from '#/lib/services/digest-article';
import {
saveDigest
} from '#/data/server-functions/digests';
import type { Digest } from '#/lib/services/digest';
import type { StrapiVideo } from '#/lib/services/videos';


// Mirrors ReadablePane for the video reader: explicit click-to-generate,
// auto-persists to the Digest row on generation, renders markdown + a
// regenerate affordance once the article exists. No lazy-on-mount — the
// user opts in.
export function DigestArticleView({
  digest,
  videos,
  article,
  onArticleGenerated,
  onSaved,
}: Readonly<{
  digest: Digest;
  videos: StrapiVideo[];
  /** Seeded from a previously-saved digest row, or populated after a fresh
   * generation. When non-null we're in the "rendered" state. */
  article: string | null;
  onArticleGenerated: (markdown: string) => void;
  onSaved: (saved: SavedDigestRef) => void;
}>) {
  if (!article) {
    return (
      <DigestArticleGenerate
        digest={digest}
        videos={videos}
        onArticleGenerated={onArticleGenerated}
        onSaved={onSaved}
      />
    );
  }
  return (
    <DigestArticleRendered
      digest={digest}
      videos={videos}
      article={article}
      onArticleGenerated={onArticleGenerated}
      onSaved={onSaved}
    />
  );
}

// Runs the two-step workflow and turns its outcome into what the page
// shows. The decisions live in generateAndSaveDigestArticle, which is
// tested without React; this only renders the result.
//
// A failed save returns an error AND the article: the model did the work,
// so the article still goes on screen and the person is told it was not
// kept. Returning ok here regardless of the save was issue #10.
export async function runGenerateAndSave(input: {
  digest: Digest;
  videos: StrapiVideo[];
  onArticleGenerated: (md: string) => void;
  onSaved: (saved: SavedDigestRef) => void;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const outcome = await generateAndSaveDigestArticle({
    digest: input.digest,
    videoIds: input.videos.map((v) => v.youtubeVideoId),
    generate: (videoIds) => generateDigestArticle({ data: { videoIds } }),
    save: (args) => saveDigest({ data: args }),
  });

  if (outcome.status === 'generate-failed') {
    return { ok: false, error: outcome.error };
  }

  input.onArticleGenerated(outcome.article);

  if (outcome.status === 'save-failed') {
    return {
      ok: false,
      error: `Article generated, but saving it failed: ${outcome.error}. Copy it before leaving this page.`,
    };
  }

  input.onSaved(outcome.saved);
  return { ok: true };
}

export function DigestArticleGenerate({
  digest,
  videos,
  onArticleGenerated,
  onSaved,
}: Readonly<{
  digest: Digest;
  videos: StrapiVideo[];
  onArticleGenerated: (md: string) => void;
  onSaved: (saved: SavedDigestRef) => void;
}>) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const kickoff = async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      const res = await runGenerateAndSave({
        digest,
        videos,
        onArticleGenerated,
        onSaved,
      });
      if (!res.ok) setError(res.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Article generation failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-8 text-center sm:p-10">
      <h2 className="display-title text-2xl text-[var(--ink)] sm:text-3xl">
        Read this digest as an article
      </h2>
      <p className="mx-auto mt-4 max-w-md text-sm leading-relaxed text-[var(--ink-muted)]">
        Turns the {videos.length}-video synthesis into a single long-form
        post — one coherent essay instead of a structured report. Cached
        once generated.
      </p>
      {error && (
        <div className="mx-auto mt-5 max-w-md rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {error}
        </div>
      )}
      <div className="mt-8 flex justify-center">
        <Button onClick={kickoff} disabled={running} size="pill">
          {running ? 'Generating…' : 'Generate article'}
        </Button>
      </div>
    </section>
  );
}

export function DigestArticleRendered({
  digest,
  videos,
  article,
  onArticleGenerated,
  onSaved,
}: Readonly<{
  digest: Digest;
  videos: StrapiVideo[];
  article: string;
  onArticleGenerated: (md: string) => void;
  onSaved: (saved: SavedDigestRef) => void;
}>) {
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateError, setRegenerateError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(article);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const regenerate = async () => {
    if (regenerating) return;
    if (
      !globalThis.confirm(
        'Regenerate the article? The current one will be replaced.',
      )
    ) {
      return;
    }
    setRegenerating(true);
    setRegenerateError(null);
    try {
      const res = await runGenerateAndSave({
        digest,
        videos,
        onArticleGenerated,
        onSaved,
      });
      if (!res.ok) setRegenerateError(res.error);
    } catch (err) {
      setRegenerateError(
        err instanceof Error ? err.message : 'Regenerating the article failed',
      );
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <>
      <article className="prose-article mx-auto max-w-2xl">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{article}</ReactMarkdown>
      </article>
      <section className="sticky bottom-4 z-10 mt-8 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-[0_4px_16px_rgba(9,9,11,0.06)]">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={copy}>
            {copied ? 'Copied' : 'Copy markdown'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={regenerate}
            disabled={regenerating}
          >
            {regenerating ? 'Regenerating…' : 'Regenerate article'}
          </Button>
        </div>
        {regenerateError && (
          <div
            className="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
            role="alert"
          >
            {regenerateError}
          </div>
        )}
      </section>
    </>
  );
}
