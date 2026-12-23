import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
createVideoService,
fetchFeedService,
fetchVideoByDocumentIdWithStatusService,
fetchVideoByVideoIdService,fetchVideoByVideoIdWithStatusService,stripVideoForClient,type PaginatedVideos,type StrapiVideo
} from '#/lib/services/videos';
import {
fetchYouTubeMeta
} from '#/lib/services/learning';
import {
startSummaryJob
} from '#/lib/services/summary-jobs';
import {
CreateVideoInputSchema,
DOCUMENT_ID,
GenerationModeSchema,
extractYouTubeVideoId,
parseTagInput,
type GenerationMode,
} from '#/lib/validations/post';

import { VideoIdSchema } from './video-id.schemas';

// =============================================================================
// Feed
// =============================================================================

const FeedQuerySchema = z.object({
  page: z.number().int().min(1).max(1000).optional(),
  pageSize: z.number().int().min(1).max(50).optional(),
  q: z.string().max(200).optional(),
  tag: z.string().max(80).optional(),
  sort: z.enum(['recent', 'score']).optional(),
  minScore: z.number().int().min(0).max(100).optional(),
});

export const getFeed = createServerFn({ method: 'GET' })
  .validator((data: z.input<typeof FeedQuerySchema>) => FeedQuerySchema.parse(data))
  .handler(async ({ data }): Promise<PaginatedVideos> => {
    return await fetchFeedService(data);
  });

// =============================================================================
// Single-video lookups
// =============================================================================

export const DocumentIdSchema = z.object({ documentId: DOCUMENT_ID });

// Route loaders need to distinguish "video doesn't exist" from "backend
// is down" so they can render distinct UI. The two `*WithStatus`
// services return `{ video, error }`, which these server fns proxy
// directly. Internal callers (other server fns, services) keep using
// the simpler nullable variants below.
export const getVideoByDocumentId = createServerFn({ method: 'GET' })
  .validator((data: { documentId: string }) => DocumentIdSchema.parse(data))
  .handler(
    async ({
      data,
    }): Promise<{ video: StrapiVideo | null; error: string | null }> => {
      return await fetchVideoByDocumentIdWithStatusService(data.documentId);
    },
  );

export const getVideoByVideoId = createServerFn({ method: 'GET' })
  .validator((data: { videoId: string }) => VideoIdSchema.parse(data))
  .handler(
    async ({
      data,
    }): Promise<{ video: StrapiVideo | null; error: string | null }> => {
      return await fetchVideoByVideoIdWithStatusService(data.videoId);
    },
  );

// =============================================================================
// Share a video
//
// Extract video id → oEmbed metadata → create Video row → fire-and-forget
// the AI summary generation. By the time the user clicks through to
// /learn/$videoId the summary is usually done (or polling catches it).
// =============================================================================

const ShareVideoInputSchema = z.object({
  url: z.string().url(),
  caption: z.string().max(500).optional(),
  tags: z.string().max(240).optional(),
  mode: GenerationModeSchema.optional(),
});

export type ShareVideoResult =
  | { status: 'created'; video: StrapiVideo }
  | { status: 'exists'; video: StrapiVideo }
  | { status: 'error'; error: string };

// Background-generation state machine lives in `lib/services/generation-state`.
// This module wires the server-fn handlers below to the Module via two hooks:
// `markVideoFailedHook` — fires after an uncaught throw so the durable
// Strapi row never gets stuck in `pending`. Three handlers (kickoff via
// share, trigger, regenerate) share the same hook.
function kickoffSummaryGeneration(videoId: string, mode?: GenerationMode) {
  void startSummaryJob(videoId, { mode });
}

export const shareVideo = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof ShareVideoInputSchema>) =>
    ShareVideoInputSchema.parse(data),
  )
  .handler(async ({ data }): Promise<ShareVideoResult> => {
    const videoId = extractYouTubeVideoId(data.url);
    if (!videoId) {
      return { status: 'error', error: "Doesn't look like a YouTube URL" };
    }

    const alreadyExists = await fetchVideoByVideoIdService(videoId);
    if (alreadyExists) {
      return { status: 'exists', video: stripVideoForClient(alreadyExists)! };
    }

    const parsed = CreateVideoInputSchema.parse({
      videoId,
      url: data.url,
      caption: data.caption,
      tagNames: parseTagInput(data.tags ?? ''),
    });

    const meta = await fetchYouTubeMeta(videoId);

    const result = await createVideoService({
      videoId: parsed.videoId,
      url: parsed.url,
      caption: parsed.caption,
      tagNames: parsed.tagNames,
      videoTitle: meta.title,
      videoAuthor: meta.author,
      videoThumbnailUrl:
        meta.thumbnailUrl ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    });

    if (!result.success) {
      if (result.kind === 'exists') {
        return { status: 'exists', video: stripVideoForClient(result.video)! };
      }
      return { status: 'error', error: result.error };
    }

    kickoffSummaryGeneration(videoId, data.mode);
    return { status: 'created', video: stripVideoForClient(result.video)! };
  });


// The rest of the video server functions, by domain. Re-exported so
// existing `#/data/server-functions/videos` imports keep working.
export * from './summaries';
export * from './video-chat';
export * from './embeddings';
export * from './transcript-indexes';
export * from './passages';
export * from './tags';
export * from './scores';
export { VideoIdOnlySchema, VideoIdSchema } from './video-id.schemas';
