import { STRAPI_URL } from '#/lib/env';
import { isUniqueViolation, seg, strapiFetch, type StrapiQuery } from './strapi-client';
import type { StoredTranscriptIndex } from './transcript';
import { friendlyBackendError } from './backend-errors';
import { normalizeTagName } from '#/lib/validations/post';

// `STRAPI_URL` is kept here only for `strapiAssetUrl` (asset URL composition
// for uploaded media). Every REST call goes through `strapi-client` instead.

// =============================================================================
// Types
// =============================================================================

export type StrapiMedia = {
  url: string;
  alternativeText: string | null;
} | null;

export type StrapiTag = {
  id: number;
  documentId: string;
  name: string;
  slug: string;
};

export type StrapiTakeaway = {
  id: number;
  text: string;
};

export type StrapiSection = {
  id: number;
  timeSec: number | null;
  heading: string;
  body: string;
};

export type StrapiActionStep = {
  id: number;
  title: string;
  body: string;
};

// Transcript = the cached YouTube caption source-of-truth. 1:1 with Video,
// but lives on its own row so the fetch is resilient: if AI generation
// fails after the fetch, the Transcript survives and regen skips YouTube.
export type StrapiTranscriptSegment = {
  text: string;
  startMs: number;
  endMs?: number;
};

export type StrapiTranscript = {
  id: number;
  documentId: string;
  youtubeVideoId: string;
  title: string | null;
  author: string | null;
  thumbnailUrl: string | null;
  language: string | null;
  durationSec: number | null;
  rawSegments: StrapiTranscriptSegment[] | null;
  rawText: string | null;
  fetchedAt: string | null;
};

export type SummaryStatus = 'pending' | 'generated' | 'failed';

export type WatchVerdict = 'skip' | 'skim' | 'worth_it';

// Threshold-based mapping for the numeric `valueScore`. New videos get
// model-produced scores at generation time; this mapping only defines the
// thresholds the verdict band falls into AND the backfill values for
// pre-existing rows that have a verdict but no score yet.
//
// Tune-ability: change a number here, re-run the Settings backfill, every
// row updates without touching the AI pipeline. The verdict↔score
// thresholds let consumers query e.g. `valueScore >= 56` to filter to
// "worth_it tier" without locking the meaning into the categorical.
export const VERDICT_THRESHOLD = {
  skip: { min: 0, max: 25, backfill: 20 },
  skim: { min: 26, max: 55, backfill: 40 },
  worth_it: { min: 56, max: 100, backfill: 70 },
} as const;

export function deriveVerdictFromScore(score: number): WatchVerdict {
  if (score < 26) return 'skip';
  if (score < 56) return 'skim';
  return 'worth_it';
}

export function backfillScoreFromVerdict(verdict: WatchVerdict): number {
  return VERDICT_THRESHOLD[verdict].backfill;
}

// Hybrid blend weights for `finalScore`. Programmatic dominant because
// signalScore varies smoothly across the library; the LLM `valueScore`
// adds contextual judgment (is this useful for someone who already
// knows X) but clusters at mental anchor values. Tunable later — change
// these and re-run the Settings backfill to update every row.
export const FINAL_SCORE_WEIGHTS = {
  signal: 0.6,
  value: 0.4,
} as const;

// Compute the hybrid `finalScore` from the two component scores.
// Fallbacks: if only one component exists, finalScore = that component
// (unweighted — there's nothing to blend it with). Returns null only
// when both components are null.
export function computeFinalScore(
  valueScore: number | null | undefined,
  signalScore: number | null | undefined,
): number | null {
  const v = typeof valueScore === 'number' ? valueScore : null;
  const s = typeof signalScore === 'number' ? signalScore : null;
  if (v === null && s === null) return null;
  if (v === null) return s;
  if (s === null) return v;
  return Math.round(
    FINAL_SCORE_WEIGHTS.signal * s + FINAL_SCORE_WEIGHTS.value * v,
  );
}

export type StrapiVideo = {
  id: number;
  documentId: string;
  youtubeVideoId: string;
  url: string;
  videoTitle: string | null;
  videoAuthor: string | null;
  videoThumbnailUrl: string | null;
  caption: string | null;
  createdAt: string;
  tags: StrapiTag[] | null;
  summaryStatus: SummaryStatus;
  summaryTitle: string | null;
  summaryDescription: string | null;
  summaryOverview: string | null;
  watchVerdict: WatchVerdict | null;
  verdictSummary: string | null;
  verdictReason: string | null;
  /** Canonical numeric score 0–100 for SQL queries / sort / threshold
   * filtering. See `VERDICT_THRESHOLD` for the score↔verdict bands. */
  valueScore: number | null;
  /** How the score was produced:
   *   • `'model'` — real, varied number from an Ollama call (new summaries
   *     or the verdict-only regenerate). Trust for ranking.
   *   • `'derived'` — placeholder midpoint (skip=20, skim=40, worth_it=70)
   *     written by the cheap SQL backfill. Useful for filtering only;
   *     UI surfaces should treat it as "needs upgrade" and offer to run
   *     the AI regenerate.
   *   • `null` — pre-feature row that was never scored, OR a video
   *     summarized before this field existed. Same UI treatment as
   *     `'derived'` — needs the AI regenerate. */
  valueScoreSource: 'model' | 'derived' | null;
  /** Per-signal sub-scores from `content-signals.ts`. Null on rows
   * generated before this field existed. Stored alongside the composite
   * for inspection and future re-tuning of the aggregation weights. */
  signalScores: {
    fillerDensity: number;
    lexicalDensity: number;
    compressionRatio: number;
    speakingPace: number;
    sponsorPresence: number;
  } | null;
  /** Composite of `signalScores` (weighted mean, 0–100). Deterministic,
   * computed from the cleaned transcript at summary-generation time. */
  signalScore: number | null;
  /** Hybrid score: weighted blend of `valueScore` (LLM contextual
   * judgment) and `signalScore` (programmatic signals). The canonical
   * field for sort/filter/rank UI. Falls back to whichever of the two
   * exists when only one is populated; null only when both are null.
   * Computed via `computeFinalScore` whenever either input is written. */
  finalScore: number | null;
  readableArticle: string | null;
  readableArticleGeneratedAt: string | null;
  readableArticleModel: string | null;
  summaryGeneratedAt: string | null;
  aiModel: string | null;
  transcriptSegments: StoredTranscriptIndex | null;
  summaryEmbedding: number[] | null;
  embeddingModel: string | null;
  embeddingVersion: number | null;
  embeddingGeneratedAt: string | null;
  passageEmbeddings: {
    model: string;
    version: number;
    generatedAt: string;
    chunks: Array<{
      text: string;
      startSec: number;
      endSec: number;
      embedding: number[];
    }>;
  } | null;
  keyTakeaways: StrapiTakeaway[] | null;
  sections: StrapiSection[] | null;
  actionSteps: StrapiActionStep[] | null;
  // 1:1 relation to Transcript (source of truth for caption data).
  // Null on pre-migration rows; populated on all freshly-generated videos.
  transcript: StrapiTranscript | null;
};

export type PaginatedVideos = {
  videos: StrapiVideo[];
  page: number;
  pageCount: number;
  total: number;
  /** Set when the Strapi call failed. Distinguishes "library is empty"
   * (videos=[], no error) from "backend is unreachable / errored"
   * (videos=[], error set). UI uses this to show a banner instead of
   * the regular empty state. */
  error?: string;
};


// =============================================================================
// Feed / search
// =============================================================================

export type FeedSort = 'recent' | 'score';

export type FeedQuery = {
  page?: number;
  pageSize?: number;
  q?: string;
  tag?: string; // slug
  /** Default `'recent'` (createdAt desc); `'score'` orders by signalScore
   * desc so highest-quality videos surface first. */
  sort?: FeedSort;
  /** Lower bound on `finalScore` (0–100). Videos with no finalScore
   * are excluded when this is set — "min score N" implies "must have
   * a score". Omit/0 = no filter. */
  minScore?: number;
};

// Strapi sort string per FeedSort. Multi-key sort puts the secondary
// fallback in last position so paginated rows are stable when many
// videos share the same score.
const SORT_BY: Record<FeedSort, string[]> = {
  recent: ['createdAt:desc'],
  // Sort by the hybrid finalScore (60% programmatic + 40% LLM).
  // Falls back to recency when scores tie.
  score: ['finalScore:desc', 'createdAt:desc'],
};

// Fields a feed card renders (VideoCard, /feed, digest selection). `id` and
// `documentId` always come back. Leaves out the summary bodies and the three
// heavy JSON fields — about 9 MB of embeddings per page before M-8.
const FEED_FIELDS = [
  'youtubeVideoId', 'videoTitle', 'videoAuthor', 'caption', 'createdAt',
  'summaryStatus', 'watchVerdict', 'verdictSummary', 'finalScore',
];

function feedQuery({
  page = 1,
  pageSize = 20,
  q,
  tag,
  sort = 'recent',
  minScore,
}: FeedQuery): StrapiQuery {
  // Keep the feed payload light. No component populate on the list view —
  // summary fields are only needed on the detail page.
  const filters: Record<string, unknown> = {};
  const trimmed = q?.trim();
  if (trimmed) {
    filters.$or = [
      { videoTitle: { $containsi: trimmed } },
      { videoAuthor: { $containsi: trimmed } },
      { caption: { $containsi: trimmed } },
      { summaryTitle: { $containsi: trimmed } },
    ];
  }
  if (tag) {
    filters.tags = { slug: { $eq: tag } };
  }
  if (typeof minScore === 'number' && minScore > 0) {
    // `$gte` excludes rows where finalScore is null, which is what we want:
    // "min score 50" should hide unrated videos, not lump them in.
    filters.finalScore = { $gte: minScore };
  }
  return {
    fields: FEED_FIELDS,
    populate: ['tags'],
    sort: SORT_BY[sort],
    pagination: { page, pageSize, withCount: true },
    ...(Object.keys(filters).length > 0
      ? { filters: filters as StrapiQuery['filters'] }
      : {}),
  };
}

export async function fetchFeedService(query: FeedQuery): Promise<PaginatedVideos> {
  const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
    query: feedQuery(query),
  });
  if (!result.ok) {
    return {
      videos: [],
      page: query.page ?? 1,
      pageCount: 0,
      total: 0,
      error: friendlyBackendError(result.status, result.error),
    };
  }
  const cleaned = (result.data ?? []).map(
    (v) => stripVideoForClient(v) as StrapiVideo,
  );
  return {
    videos: cleaned,
    page: result.meta?.pagination?.page ?? 1,
    pageCount: result.meta?.pagination?.pageCount ?? 0,
    total: result.meta?.pagination?.total ?? 0,
  };
}

// =============================================================================
// Single-video lookups
// =============================================================================

/** The whole eligible library, or the reason it couldn't be read.
 *
 * `error` set means the list is incomplete — it may be empty, or it may
 * hold the pages that arrived before the failure. Callers must not treat
 * it as the library. */
export type EmbeddingCorpus = {
  videos: StrapiVideo[];
  error?: string;
};

// Lightweight listing used by embedding-dependent features (backfill,
// relatedVideos, semantic search). Pulls the fields needed to rebuild the
// embedding text + the existing vector for comparison — nothing else.
// Paginates internally so one call returns every eligible row.
//
// A failed page returns an `error` rather than the rows collected so far.
// This is the corpus behind every cross-video surface, so swallowing the
// failure made a dead backend indistinguishable from an empty library on
// /search, the semantic feed and Related videos — and made the coverage
// panels report totals over a partial library. ADR-0007: don't swallow
// errors into empty data.
// The two fields heavy enough to be worth asking for by name. Measured on
// the live database across 192 videos:
//
//   passageEmbeddings    80 MB   (442 KB per video)
//   transcriptSegments   33 MB   (178 KB per video)  <- never returned, see below
//   summaryEmbedding    2.7 MB   (14.8 KB per video)
//   everything else      ~1 MB
//
// Pulling one a caller does not use costs that much on every request. Over
// localhost it is invisible; over a network it is the difference between a
// search and a stall.
export type CorpusField = 'summaryEmbedding' | 'passageEmbeddings';

// Every scalar on Video except the three heavy ones. Listed explicitly
// because Strapi's `fields` is an allowlist with no exclude form — a new
// attribute has to be added here to reach these callers, which is the safer
// direction to fail in.
const CORPUS_BASE_FIELDS = [
  'createdAt',
  'youtubeVideoId', 'url', 'videoTitle', 'videoAuthor', 'videoThumbnailUrl',
  'caption', 'summaryStatus', 'summaryTitle', 'summaryDescription',
  'summaryOverview', 'readableArticle', 'readableArticleGeneratedAt',
  'readableArticleModel', 'watchVerdict', 'verdictSummary', 'verdictReason',
  'valueScore', 'valueScoreSource', 'signalScores', 'signalScore',
  'finalScore', 'summaryGeneratedAt', 'aiModel', 'embeddingModel',
  'embeddingVersion', 'embeddingGeneratedAt',
];

// The Transcript fields the detail views read: TranscriptPane renders
// rawSegments, /api/notes/compose quotes rawText. Leaves out the plugin's
// searchIndex (M4) and the YouTube metadata nothing here renders.
const TRANSCRIPT_DETAIL_FIELDS = [
  'youtubeVideoId', 'title', 'author', 'thumbnailUrl', 'language',
  'durationSec', 'rawSegments', 'rawText', 'fetchedAt',
];

// Detail rows that cross to the browser (/learn, /video, digests, and the
// chat and compose API routes): every light scalar, the components and the
// transcript — never the embeddings or the stored BM25 index (M-8).
const detailQuery: StrapiQuery = {
  fields: CORPUS_BASE_FIELDS,
  populate: {
    tags: true,
    keyTakeaways: true,
    sections: true,
    actionSteps: true,
    transcript: { fields: TRANSCRIPT_DETAIL_FIELDS },
  },
};

// Server-internal rows: every field, including transcriptSegments and both
// embeddings, for chat evidence, related videos, embedding status and
// generation. Never return one to the client without stripVideoForClient.
const internalDetailQuery: StrapiQuery = {
  populate: ['tags', 'keyTakeaways', 'sections', 'actionSteps', 'transcript'],
};

/** Per-page timeout for whole-library corpus reads. */
const CORPUS_PAGE_TIMEOUT_MS = 120_000;

/**
 * Walks every generated video.
 *
 * `include` is required rather than defaulted on purpose: a default would let
 * a new call site silently pull 80 MB it does not use, and the compiler
 * naming each caller is what forced the audit that introduced it.
 *
 * `transcriptSegments` is never requested: no corpus caller reads it.
 */
export async function listAllVideosForEmbeddingService(
  include: CorpusField[],
): Promise<EmbeddingCorpus> {
  // passageEmbeddings dominates the row (~0.4 MB each): 100 of them per page
  // is ~40 MB, which a remote host does not deliver inside the default
  // timeout. Every corpus page gets a 120 s budget.
  const pageSize = include.includes('passageEmbeddings') ? 20 : 100;
  const all: StrapiVideo[] = [];
  const fields = [...CORPUS_BASE_FIELDS, ...include];
  // Every page Strapi reports. There used to be a 50-page stop (1,000
  // videos at 20 a page), past which the rest of the library was silently
  // left out. The loop ends on the server's pageCount; a page that carries
  // none counts as the last.
  for (let page = 1; ; page += 1) {
    const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
      query: {
        fields,
        populate: ['tags', 'keyTakeaways', 'sections'],
        filters: { summaryStatus: { $eq: 'generated' } },
        sort: 'createdAt:desc',
        pagination: { page, pageSize, withCount: true },
      },
      timeoutMs: CORPUS_PAGE_TIMEOUT_MS,
    });
    if (!result.ok) {
      return {
        videos: all,
        error: friendlyBackendError(result.status, result.error),
      };
    }
    // No strip here: the corpus is server-internal (ranking, coverage) and the
    // caller asked for its embedding field by name. Callers that send rows to
    // the browser strip them.
    for (const v of result.data ?? []) all.push(v);
    const pageCount = result.meta?.pagination?.pageCount ?? 1;
    if (page >= pageCount) break;
  }
  return { videos: all };
}

/** Walks every generated video, one page at a time, with the stored BM25
 *  index attached. Paged rather than collected because the indexes are the
 *  heaviest field on the row — the whole library at once is tens of MB for
 *  a count that only needs one row in memory.
 *
 *  Returns an `error` the same way `listAllVideosForEmbeddingService` does:
 *  a partial walk must not read as a complete one (ADR-0007). */
export async function forEachVideoWithIndex(
  visit: (video: StrapiVideo) => Promise<void> | void,
): Promise<{ visited: number; error?: string }> {
  const pageSize = 25;
  let visited = 0;
  for (let page = 1; page <= 200; page += 1) {
    const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
      query: {
        populate: ['sections'],
        filters: { summaryStatus: { $eq: 'generated' } },
        sort: 'createdAt:desc',
        pagination: { page, pageSize, withCount: true },
      },
    });
    if (!result.ok) {
      return { visited, error: friendlyBackendError(result.status, result.error) };
    }
    for (const v of result.data ?? []) {
      await visit(v);
      visited += 1;
    }
    const pageCount = result.meta?.pagination?.pageCount ?? 1;
    if (page >= pageCount) break;
  }
  return { visited };
}

/** Writes just the stored index back. Deliberately narrow: the backfill
 *  must not touch summary fields, scores or timestamps. */
export async function updateVideoIndexService(
  documentId: string,
  transcriptSegments: StoredTranscriptIndex,
): Promise<{ success: true } | { success: false; error: string }> {
  const result = await strapiFetch<StrapiVideo>('PUT', `/api/yt-kb/videos/${seg(documentId)}`, {
    body: { data: { transcriptSegments } },
  });
  if (!result.ok) {
    return { success: false, error: friendlyBackendError(result.status, result.error) };
  }
  return { success: true };
}

// NOTE: these two fetchers return the FULL video row including
// `transcriptSegments`. They're used by server-internal callers (chat
// retrieval, evidence extraction, digest chat) that read the BM25 index.
// Server functions / route loaders that ship a video to the client must
// pass it through `stripVideoForClient` before returning, or use the
// `*WithStatus` siblings below which strip automatically.
export async function fetchVideoByDocumentIdService(
  documentId: string,
): Promise<StrapiVideo | null> {
  const result = await strapiFetch<StrapiVideo>(
    'GET',
    `/api/yt-kb/videos/${seg(documentId)}`,
    { query: internalDetailQuery },
  );
  return result.ok ? (result.data ?? null) : null;
}

export async function fetchVideoByVideoIdService(
  videoId: string,
): Promise<StrapiVideo | null> {
  const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
    query: {
      ...internalDetailQuery,
      filters: { youtubeVideoId: { $eq: videoId } },
      pagination: { pageSize: 1 },
    },
  });
  return result.ok ? (result.data?.[0] ?? null) : null;
}

// Sibling shape that distinguishes "video doesn't exist" (video=null,
// error=null) from "couldn't reach the backend" (video=null, error
// set). Used by route loaders so the UI can render a backend-down
// banner instead of a generic "not found" page when Strapi is down.
//
// 404 from Strapi is treated as `video: null, error: null` — the row
// simply doesn't exist. Other failures (status 0, 5xx, etc.) populate
// `error` via friendlyBackendError. Existing callers that use
// fetchVideoByVideoIdService directly are unaffected.
export type VideoLookup = { video: StrapiVideo | null; error: string | null };

// Null the three heavy server-only fields on any video about to cross the
// server→client boundary: the stored BM25 index (`transcriptSegments`) and
// both embeddings. The UI reads none of them (M-8); together they were ~9 MB
// per feed page. The allowlisted queries above no longer fetch them, so this
// is the backstop for rows that came from an internal query. seroval 1.6.2+
// round-trips reserved-name keys (seroval-safety.test.ts), so this is
// payload hygiene, not a crash workaround.
export function stripVideoForClient(video: StrapiVideo | null): StrapiVideo | null {
  if (!video) return video;
  return { ...video, transcriptSegments: null, summaryEmbedding: null, passageEmbeddings: null };
}

export async function fetchVideoByDocumentIdWithStatusService(
  documentId: string,
): Promise<VideoLookup> {
  const result = await strapiFetch<StrapiVideo>(
    'GET',
    `/api/yt-kb/videos/${seg(documentId)}`,
    { query: detailQuery },
  );
  if (result.ok) {
    return { video: stripVideoForClient(result.data ?? null), error: null };
  }
  if (result.status === 404) return { video: null, error: null };
  return { video: null, error: friendlyBackendError(result.status, result.error) };
}

export async function fetchVideoByVideoIdWithStatusService(
  videoId: string,
): Promise<VideoLookup> {
  const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
    query: {
      ...detailQuery,
      filters: { youtubeVideoId: { $eq: videoId } },
      pagination: { pageSize: 1 },
    },
  });
  if (result.ok) {
    return { video: stripVideoForClient(result.data?.[0] ?? null), error: null };
  }
  // The list endpoint never 404s — an unknown id returns `data: []`.
  // So any non-OK is a real backend failure.
  return { video: null, error: friendlyBackendError(result.status, result.error) };
}

/** Server-only: the full row for a youtubeVideoId — the stored BM25 index
 *  (`transcriptSegments`) and the embeddings included — with the same
 *  "no such row" vs "backend down" split as
 *  fetchVideoByVideoIdWithStatusService (ADR-0007). For the chat API
 *  routes, which retrieve passages from the index and never send the row
 *  to the browser (B-6). Never return its row to a client without
 *  stripVideoForClient. */
export async function fetchVideoByVideoIdForServerWithStatusService(
  videoId: string,
): Promise<VideoLookup> {
  const result = await strapiFetch<StrapiVideo[]>('GET', '/api/yt-kb/videos', {
    query: {
      ...internalDetailQuery,
      filters: { youtubeVideoId: { $eq: videoId } },
      pagination: { pageSize: 1 },
    },
  });
  if (result.ok) return { video: result.data?.[0] ?? null, error: null };
  // The list endpoint never 404s — an unknown id returns `data: []`.
  return { video: null, error: friendlyBackendError(result.status, result.error) };
}

// =============================================================================
// Create a video (with tag upsert)
// =============================================================================

export type CreateVideoServiceInput = {
  videoId: string;
  url: string;
  caption?: string;
  videoTitle?: string;
  videoAuthor?: string;
  videoThumbnailUrl?: string;
  tagNames: string[];
};

export type CreateVideoServiceResult =
  | { success: true; video: StrapiVideo }
  | { success: false; kind: 'exists'; video: StrapiVideo }
  | { success: false; kind: 'error'; error: string };

export async function createVideoService(
  input: CreateVideoServiceInput,
): Promise<CreateVideoServiceResult> {
  // Pre-check so the common case returns 'exists' without a failed POST.
  // The unique index decides races; those come back as a 400 and are
  // re-read below.
  const existing = await fetchVideoByVideoIdService(input.videoId);
  if (existing) return { success: false, kind: 'exists', video: existing };

  const tagDocumentIds: string[] = [];
  for (const raw of input.tagNames) {
    const existingTag = await findTagByNameService(raw);
    if (existingTag) {
      tagDocumentIds.push(existingTag.documentId);
      continue;
    }
    const created = await createTagService(raw);
    // A tag that cannot be stored stops the share: dropping it silently
    // was M-12.
    if (!created.ok) {
      return { success: false, kind: 'error', error: `Could not create tag "${raw}": ${created.error}` };
    }
    tagDocumentIds.push(created.tag.documentId);
  }

  const body = {
    data: {
      youtubeVideoId: input.videoId,
      url: input.url,
      caption: input.caption,
      videoTitle: input.videoTitle,
      videoAuthor: input.videoAuthor,
      videoThumbnailUrl: input.videoThumbnailUrl,
      tags: tagDocumentIds,
      summaryStatus: 'pending' as SummaryStatus,
    },
  };

  const result = await strapiFetch<StrapiVideo>('POST', '/api/yt-kb/videos', { body });
  if (!result.ok) {
    if (isUniqueViolation(result)) {
      const raced = await fetchVideoByVideoIdService(input.videoId);
      if (raced) return { success: false, kind: 'exists', video: raced };
    }
    return { success: false, kind: 'error', error: result.error };
  }
  return { success: true, video: result.data };
}

// =============================================================================
// Update a video (used by the summary-generation pipeline to land AI output)
// =============================================================================

export type UpdateVideoSummaryInput = {
  documentId: string;
  summaryTitle: string;
  summaryDescription: string;
  summaryOverview: string;
  watchVerdict: WatchVerdict;
  verdictSummary: string;
  verdictReason: string;
  valueScore: number;
  /** Always `'model'` when written through this path — full summary
   * generation and the verdict-only regen both produce real scores. */
  valueScoreSource: 'model';
  /** Programmatic content-quality sub-scores (filler / lexical / etc).
   * Computed by `computeSignalScores` in `content-signals.ts`. */
  signalScores: {
    fillerDensity: number;
    lexicalDensity: number;
    compressionRatio: number;
    speakingPace: number;
    sponsorPresence: number;
  };
  /** Composite weighted aggregate of `signalScores`. */
  signalScore: number;
  /** Hybrid blend of `valueScore` + `signalScore` (see `computeFinalScore`).
   * Always derivable from the other two fields — caller computes and
   * passes it. Storing avoids client-side post-processing for sort. */
  finalScore: number;
  aiModel: string;
  transcriptSegments?: StoredTranscriptIndex;
  keyTakeaways: Array<{ text: string }>;
  sections: Array<{ timeSec?: number; heading: string; body: string }>;
  actionSteps: Array<{ title: string; body: string }>;
};

export async function updateVideoSummaryService(
  input: UpdateVideoSummaryInput,
): Promise<
  { success: true; video: StrapiVideo } | { success: false; error: string; status: number }
> {
  const { documentId, ...rest } = input;
  const result = await putVideo(documentId, {
    ...rest,
    summaryStatus: 'generated' as SummaryStatus,
    summaryError: null,
    summaryGeneratedAt: new Date().toISOString(),
  });
  if (!result.ok) return { success: false, error: result.error, status: result.status };
  return { success: true, video: result.data };
}

// Dedicated writer for embedding fields. Keeping this isolated from the
// summary write path lets the embedding layer evolve (different storage,
// pgvector migration, tier-2 passage-level vectors) without touching
// summary code.
export async function updateVideoEmbeddingService(input: {
  documentId: string;
  embedding: number[];
  model: string;
  version: number;
  generatedAt: string;
}): Promise<{ success: true } | { success: false; error: string }> {
  const result = await strapiFetch<StrapiVideo>(
    'PUT',
    `/api/yt-kb/videos/${seg(input.documentId)}`,
    {
      body: {
        data: {
          summaryEmbedding: input.embedding,
          embeddingModel: input.model,
          embeddingVersion: input.version,
          embeddingGeneratedAt: input.generatedAt,
        },
      },
    },
  );
  return result.ok ? { success: true } : { success: false, error: result.error };
}

// Dedicated writer for the Tier-2 passage-index JSON blob.
export async function updateVideoPassagesService(input: {
  documentId: string;
  passageEmbeddings: NonNullable<StrapiVideo['passageEmbeddings']>;
}): Promise<{ success: true } | { success: false; error: string }> {
  const result = await strapiFetch<StrapiVideo>(
    'PUT',
    `/api/yt-kb/videos/${seg(input.documentId)}`,
    { body: { data: { passageEmbeddings: input.passageEmbeddings } } },
  );
  return result.ok ? { success: true } : { success: false, error: result.error };
}

/** Flip a row to `failed`.
 *
 *  Returns the result rather than swallowing it: when Strapi is the thing
 *  that's down, this write fails too and the row is genuinely stuck in
 *  `pending`. The caller needs to be able to say so. */
// Fields strapi-plugin-yt-kb added after 0.1.x. A plugin that lacks one
// answers a write carrying it with 400 "Invalid key <name>"; the write is
// then retried without the newer fields, so the app keeps working against
// a Strapi that hasn't been upgraded yet. Drop a key from here once every
// Strapi the app talks to has the release that added it.
const NEWER_PLUGIN_FIELDS = ['summaryError'] as const;

async function putVideo<T = StrapiVideo>(
  documentId: string,
  data: Record<string, unknown>,
) {
  const path = `/api/yt-kb/videos/${seg(documentId)}`;
  const result = await strapiFetch<T>('PUT', path, { body: { data } });
  if (result.ok || result.status !== 400) return result;
  const unknown = NEWER_PLUGIN_FIELDS.filter(
    (key) => key in data && result.error.includes(`Invalid key ${key}`),
  );
  if (unknown.length === 0) return result;
  const older = Object.fromEntries(
    Object.entries(data).filter(([key]) => !(unknown as readonly string[]).includes(key)),
  );
  return strapiFetch<T>('PUT', path, { body: { data: older } });
}

export async function markSummaryFailedService(
  documentId: string,
  reason?: string,
): Promise<{ success: true } | { success: false; error: string }> {
  const result = await putVideo(documentId, {
    summaryStatus: 'failed',
    ...(reason ? { summaryError: reason } : {}),
  });
  if (!result.ok) {
    return { success: false, error: friendlyBackendError(result.status, result.error) };
  }
  return { success: true };
}

// Partial-update path for the verdict-only fields (regenerate-verdict
// surface). Touches ONLY the four verdict-shaped fields — leaves
// summaryTitle / sections / takeaways / actionSteps / transcriptSegments
// alone. Used by per-video "Regenerate verdict" and the Settings bulk.
export async function updateVideoVerdictService(input: {
  documentId: string;
  watchVerdict: WatchVerdict;
  verdictSummary: string;
  verdictReason: string;
  valueScore: number;
  /** Recomputed hybrid score. Caller is expected to derive this from the
   * new valueScore + the row's existing signalScore via
   * `computeFinalScore` and pass it here so we keep all three fields
   * in sync after a verdict-only regen. */
  finalScore: number;
}): Promise<{ success: true } | { success: false; error: string }> {
  const result = await strapiFetch<StrapiVideo>(
    'PUT',
    `/api/yt-kb/videos/${seg(input.documentId)}`,
    {
      body: {
        data: {
          watchVerdict: input.watchVerdict,
          verdictSummary: input.verdictSummary,
          verdictReason: input.verdictReason,
          valueScore: input.valueScore,
          valueScoreSource: 'model',
          finalScore: input.finalScore,
        },
      },
    },
  );
  return result.ok ? { success: true } : { success: false, error: result.error };
}

// Partial-update path for the signal-score fields (programmatic content
// signals). Touches ONLY the two signal fields — verdict + summary
// fields stay untouched. Used by the Settings signal-scores backfill.
export async function updateVideoSignalScoresService(input: {
  documentId: string;
  signalScores: NonNullable<StrapiVideo['signalScores']>;
  signalScore: number;
  /** Recomputed hybrid score. Caller derives this from the new
   * signalScore + the row's existing valueScore via
   * `computeFinalScore` and passes it here. Keeps all three fields in
   * sync after a signal-only regen. */
  finalScore: number;
}): Promise<{ success: true } | { success: false; error: string }> {
  const result = await strapiFetch<StrapiVideo>(
    'PUT',
    `/api/yt-kb/videos/${seg(input.documentId)}`,
    {
      body: {
        data: {
          signalScores: input.signalScores,
          signalScore: input.signalScore,
          finalScore: input.finalScore,
        },
      },
    },
  );
  return result.ok ? { success: true } : { success: false, error: result.error };
}

// Partial-update path for the value-score fields. Used by the Settings
// backfill that derives a placeholder valueScore from an existing verdict
// on rows generated before the score existed. A service rather than a raw
// PUT so that every write of a score field goes through this file — the
// property ADR-0005 claims and, until issue #5, did not have.
export async function updateVideoValueScoreService(input: {
  documentId: string;
  valueScore: number;
  /** `'derived'` marks a placeholder backfilled from the verdict, so the
   *  UI can tell it apart from a real model score. */
  valueScoreSource: 'derived' | 'model';
  /** Recomputed hybrid score, from the new valueScore and the row's
   *  existing signalScore via `computeFinalScore`. */
  finalScore: number;
}): Promise<{ success: true } | { success: false; error: string }> {
  const result = await strapiFetch<StrapiVideo>(
    'PUT',
    `/api/yt-kb/videos/${seg(input.documentId)}`,
    {
      body: {
        data: {
          valueScore: input.valueScore,
          valueScoreSource: input.valueScoreSource,
          finalScore: input.finalScore,
        },
      },
    },
  );
  return result.ok ? { success: true } : { success: false, error: result.error };
}

// Writes only the hybrid score, for rows whose two components are already
// correct — the Settings finalScore backfill after a weight change.
export async function updateVideoFinalScoreService(input: {
  documentId: string;
  finalScore: number;
}): Promise<{ success: true } | { success: false; error: string }> {
  const result = await strapiFetch<StrapiVideo>(
    'PUT',
    `/api/yt-kb/videos/${seg(input.documentId)}`,
    { body: { data: { finalScore: input.finalScore } } },
  );
  return result.ok ? { success: true } : { success: false, error: result.error };
}

// Manually set the timeSec of a single section on a Video row. Strapi's
// repeatable-component semantics mean we have to PUT the whole sections
// array back with the one field updated. Keeps heading/body untouched.
export async function updateSectionTimecodeService(input: {
  documentId: string;
  sectionId: number;
  timeSec: number;
}): Promise<{ success: true } | { success: false; error: string }> {
  // Fetch current sections so we can resend the array with one edit.
  const read = await strapiFetch<StrapiVideo>(
    'GET',
    `/api/yt-kb/videos/${seg(input.documentId)}`,
    { query: detailQuery },
  );
  if (!read.ok) return { success: false, error: read.error };
  const video = read.data;
  if (!video) return { success: false, error: 'Video not found' };

  const currentSections = video.sections ?? [];
  let matched = false;
  const nextSections = currentSections.map((s) => {
    if (s.id !== input.sectionId) return { heading: s.heading, body: s.body, timeSec: s.timeSec };
    matched = true;
    return { heading: s.heading, body: s.body, timeSec: input.timeSec };
  });
  if (!matched) return { success: false, error: 'Section not found on this video' };

  const write = await strapiFetch<StrapiVideo>(
    'PUT',
    `/api/yt-kb/videos/${seg(input.documentId)}`,
    { body: { data: { sections: nextSections } } },
  );
  return write.ok ? { success: true } : { success: false, error: write.error };
}

// Flip a completed (or failed) summary back to 'pending' so the generation
// pipeline treats it as fresh work. Intentionally does NOT clear the old
// summary fields — if regeneration fails, the previous content is still on
// the row and can be recovered by clearing the pending flag.
export async function markSummaryPendingService(
  documentId: string,
): Promise<{ success: true } | { success: false; error: string }> {
  const result = await strapiFetch<StrapiVideo>('PUT', `/api/yt-kb/videos/${seg(documentId)}`, {
    body: { data: { summaryStatus: 'pending' } },
  });
  return result.ok ? { success: true } : { success: false, error: result.error };
}

// =============================================================================
// Transcript (cached YouTube caption source)
//
// Transcripts live on their own collection keyed by youtubeVideoId. The
// generation pipeline looks one up first; if found, it reuses the cached
// segments. Otherwise it asks Strapi to fetch and store one. If the AI
// generation crashes downstream, the Transcript remains saved — the next
// retry skips the YouTube fetch.
// =============================================================================

export async function fetchTranscriptByVideoIdService(
  videoId: string,
): Promise<StrapiTranscript | null> {
  const result = await strapiFetch<StrapiTranscript[]>('GET', '/api/yt-kb/transcripts', {
    query: {
      filters: { youtubeVideoId: { $eq: videoId } },
      pagination: { pageSize: 1 },
    },
  });
  return result.ok ? (result.data?.[0] ?? null) : null;
}

export type TranscriptFetchAction = 'created' | 'updated' | 'skipped';

/** Why strapi-plugin-yt-kb could not fetch a transcript (its TranscriptFetchError reasons). */
export type TranscriptFetchReason =
  | 'invalid_id'
  | 'unavailable'
  | 'no_captions'
  | 'blocked'
  | 'rate_limited'
  | 'network';

const TRANSCRIPT_FETCH_REASONS: ReadonlySet<string> = new Set<TranscriptFetchReason>([
  'invalid_id',
  'unavailable',
  'no_captions',
  'blocked',
  'rate_limited',
  'network',
]);

export const TRANSCRIPT_FETCH_TIMEOUT_MS = 120_000;

/** Ask Strapi to fetch a transcript from YouTube and store it.
 *
 *  The app never talks to YouTube itself: strapi-plugin-yt-kb does the fetch
 *  (POST /api/yt-kb/transcripts/fetch), stores the row, and returns it. A
 *  stored transcript comes back as `skipped` unless `force` is set, which
 *  re-fetches and replaces it. One fetcher and one proxy setting (the
 *  plugin's `proxyUrl`, default PROXY_URL), shared with the MCP tools.
 *
 *  On failure, `status` is the HTTP status (0 = Strapi unreachable) and
 *  `reason` the plugin's TranscriptFetchError reason, or null when the
 *  failure was not one (auth, Strapi down, unexpected 500). */
export async function requestTranscriptFetchService(
  videoId: string,
  { force }: { force: boolean },
): Promise<
  | { success: true; action: TranscriptFetchAction; transcript: StrapiTranscript }
  | { success: false; error: string; status: number; reason: TranscriptFetchReason | null }
> {
  const result = await strapiFetch<StrapiTranscript>('POST', '/api/yt-kb/transcripts/fetch', {
    body: { data: { videoId, force } },
    timeoutMs: TRANSCRIPT_FETCH_TIMEOUT_MS,
  });
  if (result.ok && result.data) {
    const action = (result.meta as { action?: TranscriptFetchAction } | undefined)?.action;
    return { success: true, action: action ?? 'created', transcript: result.data };
  }
  if (result.ok) {
    return { success: false, error: 'Transcript fetch returned no row', status: 200, reason: null };
  }
  const raw = result.details?.reason;
  const reason =
    typeof raw === 'string' && TRANSCRIPT_FETCH_REASONS.has(raw) ? (raw as TranscriptFetchReason) : null;
  // A reasoned failure is the plugin saying what YouTube did (no captions,
  // bot wall, rate limit); its message says which, so pass it through
  // rather than the generic "Backend error".
  return {
    success: false,
    error: reason ? result.error : friendlyBackendError(result.status, result.error),
    status: result.status,
    reason,
  };
}

// Attach a Transcript to a Video via the 1:1 relation. Used after the
// Transcript row is created so subsequent reads of the Video populate it.
export async function linkVideoToTranscriptService(
  videoDocumentId: string,
  transcriptDocumentId: string,
): Promise<{ success: true } | { success: false; error: string }> {
  const result = await strapiFetch<StrapiVideo>(
    'PUT',
    `/api/yt-kb/videos/${seg(videoDocumentId)}`,
    { body: { data: { transcript: transcriptDocumentId } } },
  );
  return result.ok ? { success: true } : { success: false, error: result.error };
}

// =============================================================================
// Tags
// =============================================================================

export async function findTagByNameService(rawName: string): Promise<StrapiTag | null> {
  const name = normalizeTagName(rawName);
  if (!name) return null;
  const result = await strapiFetch<StrapiTag[]>('GET', '/api/yt-kb/tags', {
    query: {
      filters: { name: { $eq: name } },
      pagination: { pageSize: 1 },
    },
  });
  return result.ok ? (result.data?.[0] ?? null) : null;
}

export async function searchTagsService(query: string, limit = 8): Promise<StrapiTag[]> {
  const q = normalizeTagName(query);
  const result = await strapiFetch<StrapiTag[]>('GET', '/api/yt-kb/tags', {
    query: {
      ...(q ? { filters: { name: { $containsi: q } } } : {}),
      sort: 'name:asc',
      pagination: { pageSize: limit },
    },
  });
  return result.ok ? (result.data ?? []) : [];
}

async function createTagService(
  name: string,
): Promise<{ ok: true; tag: StrapiTag } | { ok: false; error: string }> {
  const result = await strapiFetch<StrapiTag>('POST', '/api/yt-kb/tags', {
    body: { data: { name } },
  });
  if (result.ok) return { ok: true, tag: result.data };
  // Another writer created it first: use theirs.
  if (isUniqueViolation(result)) {
    const raced = await findTagByNameService(name);
    if (raced) return { ok: true, tag: raced };
  }
  return { ok: false, error: result.error };
}

// =============================================================================
// Asset URL helper
// =============================================================================

export const strapiAssetUrl = (path: string | null | undefined) => {
  if (!path) return null;
  if (path.startsWith('data:') || path.startsWith('http') || path.startsWith('//')) {
    return path;
  }
  return `${STRAPI_URL}${path}`;
};
