import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
listAllVideosForEmbeddingService,searchTagsService,type StrapiTag
} from '#/lib/services/videos';
import {
aggregateTagsFromNeighbors,cosineSimilarity,
embedText,
embeddingStatus,type SuggestedTag
} from '#/lib/services/embeddings';
import {
fetchYouTubeMeta
} from '#/lib/services/learning';
import {
extractYouTubeVideoId
} from '#/lib/validations/post';


// =============================================================================
// Suggest tags at ingest — given a YouTube URL the user is about to share,
// embed a lightweight description (title + author from oEmbed) and aggregate
// tags from the K most semantically similar videos already in the library.
//
// Best-effort everywhere: any failure (Ollama down, empty library, oEmbed
// rate-limited, URL can't be parsed) returns an empty suggestion list so
// the form shows nothing rather than blocking or erroring.
// =============================================================================

const SuggestTagsSchema = z.object({
  url: z.string().min(1).max(500),
});

export type SuggestTagsResult =
  | { status: 'ok'; suggestions: SuggestedTag[] }
  | { status: 'error'; error: string };

export const suggestTagsForUrl = createServerFn({ method: 'GET' })
  .validator((data: z.input<typeof SuggestTagsSchema>) =>
    SuggestTagsSchema.parse(data),
  )
  .handler(async ({ data }): Promise<SuggestTagsResult> => {
    const videoId = extractYouTubeVideoId(data.url);
    if (!videoId) return { status: 'ok', suggestions: [] };

    // Lightweight metadata — oEmbed gives us title + author, enough to
    // place the video in topic space before the full summary exists.
    const meta = await fetchYouTubeMeta(videoId).catch(
      () => ({ title: undefined, author: undefined }) as const,
    );
    const probeText = [meta.title, meta.author]
      .filter(Boolean)
      .join('\n')
      .trim();
    if (!probeText) return { status: 'ok', suggestions: [] };

    let qVec: number[];
    try {
      qVec = await embedText(probeText, 'query');
    } catch {
      // Ollama down / embed model not pulled — silent fallback.
      return { status: 'ok', suggestions: [] };
    }

    const { videos: all, error: corpusError } =
      await listAllVideosForEmbeddingService(['summaryEmbedding']);
    if (corpusError) return { status: 'error', error: corpusError };
    const candidates = all.filter(
      (v) =>
        v.youtubeVideoId !== videoId &&
        embeddingStatus(v) === 'current' &&
        Array.isArray(v.summaryEmbedding),
    );
    if (candidates.length === 0) return { status: 'ok', suggestions: [] };

    const K = 5;
    const MIN_NEIGHBOR_SCORE = 0.4;
    const neighbors = candidates
      .map((video) => ({
        score: cosineSimilarity(qVec, video.summaryEmbedding as number[]),
        tags: video.tags,
      }))
      .filter((n) => n.score >= MIN_NEIGHBOR_SCORE)
      .sort((a, b) => b.score - a.score)
      .slice(0, K);

    const suggestions = aggregateTagsFromNeighbors(neighbors, 5);
    return { status: 'ok', suggestions };
  });

// =============================================================================
// Tag autocomplete
// =============================================================================

const TagSearchSchema = z.object({ q: z.string().max(40).default('') });

export const searchTags = createServerFn({ method: 'GET' })
  .validator((data: z.input<typeof TagSearchSchema>) => TagSearchSchema.parse(data))
  .handler(async ({ data }): Promise<StrapiTag[]> => {
    return await searchTagsService(data.q);
  });
