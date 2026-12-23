import { useEffect,useState } from 'react';
import { useRouter } from '@tanstack/react-router';
import { Button } from '#/components/ui/button';
import { GenerationModeSelect } from '#/components/GenerationModeSelect';
import {
getEmbeddingStatus,regenerateSummary,
regenerateVideoEmbedding,type EmbeddingStatusResult
} from '#/data/server-functions/videos';
import type { VideoEmbeddingStatus } from '#/lib/services/embeddings';
import type { StrapiVideo } from '#/lib/services/videos';
import type { GenerationMode } from '#/lib/validations/post';


// Topical embedding status + regenerate affordance. Reads embeddingModel / embeddingVersion / embeddingGeneratedAt from the loaded row; the vector itself never reaches the browser (M-8).
export function EmbeddingPanel({ video }: Readonly<{ video: StrapiVideo }>) {
  const router = useRouter();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // `embeddingStatus` needs the current model/version, which live in the
  // server-side env — so ask the server rather than guessing. The previous
  // version of this panel hard-coded 'current' for any non-empty vector,
  // which meant a stale embedding rendered as healthy while Related
  // videos silently returned nothing for the same row.
  const [remote, setRemote] = useState<EmbeddingStatusResult | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await getEmbeddingStatus({
        data: { videoId: video.youtubeVideoId },
      });
      if (!cancelled) setRemote(res);
    })();
    return () => {
      cancelled = true;
    };
  }, [video.youtubeVideoId, video.embeddingGeneratedAt]);

  const status: VideoEmbeddingStatus =
    remote && remote.status !== 'error'
      ? remote.status
      : video.embeddingGeneratedAt
        ? 'current'
        : 'missing';

  const handleRegenerate = async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      const res = await regenerateVideoEmbedding({
        data: { videoId: video.youtubeVideoId },
      });
      if (res.status === 'error') {
        setError(res.error);
        return;
      }
      await router.invalidate();
    } finally {
      setRunning(false);
    }
  };

  const label =
    status === 'missing' ? 'Generate embedding' : 'Regenerate embedding';

  const staleNote =
    remote && remote.status === 'stale'
      ? `Stale — built with ${remote.model ?? 'an older model'} v${
          remote.version ?? '?'
        }, current is ${remote.currentModel} v${remote.currentVersion}. Related videos and semantic search skip this row until it is regenerated.`
      : null;

  return (
    <div className="mt-8 border-t border-[var(--line)] pt-5">
      <h3 className="mb-2 text-sm font-medium text-[var(--ink)]">
        Semantic embedding
      </h3>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-xl text-xs text-[var(--ink-muted)]">
          {status === 'missing' ? (
            <>
              No topical embedding yet. Generate one to enable related-video
              suggestions and library-wide semantic search for this video.
            </>
          ) : staleNote ? (
            <>{staleNote}</>
          ) : (
            <>
              Embedded{' '}
              {video.embeddingGeneratedAt
                ? new Date(video.embeddingGeneratedAt).toLocaleDateString()
                : '—'}
              {video.embeddingModel ? ` · ${video.embeddingModel}` : null}
              {typeof video.embeddingVersion === 'number'
                ? ` · v${video.embeddingVersion}`
                : null}
              . Regenerate after a summary regenerate or an embedding-model
              upgrade.
            </>
          )}
        </p>
        <div className="flex flex-col items-end gap-1">
          <Button
            type="button"
            size="pill"
            variant="outline"
            onClick={handleRegenerate}
            disabled={running}
          >
            {running ? 'Generating…' : label}
          </Button>
          {error && <span className="text-xs text-destructive">{error}</span>}
        </div>
      </div>
    </div>
  );
}

export function RegenerateButton({ videoId }: Readonly<{ videoId: string }>) {
  const router = useRouter();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<GenerationMode>('auto');

  const handleClick = async () => {
    if (running) return;
    if (
      !window.confirm(
        'Regenerate the summary? The old content stays if regeneration fails, and is replaced on success.',
      )
    ) {
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const result = await regenerateSummary({ data: { videoId, mode } });
      if (result.status === 'error') {
        setError(result.error);
        return;
      }
      await router.invalidate();
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <GenerationModeSelect
        value={mode}
        onChange={setMode}
        disabled={running}
        id="regenerate-mode"
        className="w-full sm:w-80"
        trailing={
          <Button
            type="button"
            size="pill"
            variant="outline"
            onClick={handleClick}
            disabled={running}
            className="shrink-0"
          >
            {running ? 'Starting…' : 'Regenerate'}
          </Button>
        }
      />
      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  );
}
