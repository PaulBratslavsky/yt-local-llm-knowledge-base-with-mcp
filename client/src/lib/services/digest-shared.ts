// The parts of the digest module the browser needs: the selection limits
// and matching a model-written title back to a source video. Kept apart from
// digest.ts, which imports the Ollama gateway — a component importing a
// constant from there shipped the `ollama` package to the browser
// (ollama-client-bundle.guard.test.ts).

export const DIGEST_MAX_VIDEOS = 5;
export const DIGEST_MIN_VIDEOS = 2;

// Fuzzy-match the model's returned `videoTitle` strings against the real
// selected videos. The model is instructed to use input titles verbatim but
// can paraphrase, typo, or return "Video A". Drop any match that doesn't
// resolve — logged so bad output surfaces in the server terminal.
function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type DigestSourceVideo = {
  documentId: string;
  youtubeVideoId: string;
  videoTitle: string | null;
  videoAuthor: string | null;
  videoThumbnailUrl: string | null;
};

export function resolveVideoTitle(
  candidate: string,
  videos: DigestSourceVideo[],
): DigestSourceVideo | null {
  const target = normalizeTitle(candidate);
  if (!target) return null;

  // Exact match first
  for (const v of videos) {
    if (!v.videoTitle) continue;
    if (normalizeTitle(v.videoTitle) === target) return v;
  }

  // Prefix / contains fallback — either direction (the model might
  // truncate a long title, or pad a short one with extra words)
  for (const v of videos) {
    if (!v.videoTitle) continue;
    const vt = normalizeTitle(v.videoTitle);
    if (vt.includes(target) || target.includes(vt)) return v;
  }

  return null;
}
