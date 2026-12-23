// Semantic neighbors for a video by cosine similarity over the stored
// summary embeddings. Mirrors the /learn-page "Related videos" card but
// callable from an MCP client so a frontier model can pull topical
// context when reasoning about a single video.

import { z } from '@strapi/utils';
import type { ToolDef } from '../registry';
import { resolveByEitherId } from './video-access';
import { cosineSimilarity, type VideoWithEmbedding } from '../utils/embeddings';

const schema = z.object({
  videoId: z
    .string()
    .min(1)
    .describe('Either the youtubeVideoId or the Strapi documentId.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe('Max neighbors to return. Default 6.'),
  minScore: z
    .number()
    .min(-1)
    .max(1)
    .optional()
    .describe(
      'Cosine floor — neighbors below this are filtered. Default 0.5.',
    ),
});

type VideoRow = VideoWithEmbedding & {
  documentId: string;
  youtubeVideoId: string;
  videoTitle: string | null;
  videoAuthor: string | null;
  summaryStatus?: string;
};

export const relatedVideosTool: ToolDef<z.infer<typeof schema>> = {
  name: 'relatedVideos',
  description:
    'Find semantically similar videos in the library by cosine similarity over the per-video topical embedding. Returns youtubeVideoId + documentId + title + author + score for each neighbor. Only videos embedded with the same model and version as the target are compared. The target must have an embedding — make one from the app\'s /settings page if it doesn\'t.',
  schema,
  execute: async (
    { videoId, limit = 6, minScore = 0.5 },
    { strapi },
  ) => {
    // Resolve the target by either id form — matches the pattern used in
    // other tools (getVideo, saveNote).
    const target = await resolveByEitherId<VideoRow>(strapi, videoId);
    if (!target) return { error: `No video found for "${videoId}".` };

    if (!Array.isArray(target.summaryEmbedding) || target.summaryEmbedding.length === 0) {
      return {
        error:
          'Target video has no embedding. Make one from the app\'s /settings page (embedding runs in the app, next to Ollama).',
      };
    }
    const targetVec = target.summaryEmbedding;

    // Project to what the scorer reads. Without this the query pulls every
    // generated row whole — transcriptSegments, readableArticle and
    // passageEmbeddings included — to produce a handful of neighbours.
    const all = (await strapi.documents('plugin::yt-kb.video').findMany({
      filters: { summaryStatus: { $eq: 'generated' } },
      fields: [
        'documentId',
        'youtubeVideoId',
        'videoTitle',
        'videoAuthor',
        'summaryStatus',
        'summaryEmbedding',
        'embeddingModel',
        'embeddingVersion',
      ],
      limit: 1000,
    } as never)) as unknown as VideoRow[];

    const scored = all
      .filter(
        (v) =>
          v.documentId !== target!.documentId &&
          // Same vector space as the target: the same model and the same
          // text-builder version made both. Not the host's env — a hosted
          // Strapi doesn't know which model the app embeds with.
          v.embeddingModel === target!.embeddingModel &&
          v.embeddingVersion === target!.embeddingVersion &&
          Array.isArray(v.summaryEmbedding),
      )
      .map((v) => ({
        v,
        score: cosineSimilarity(targetVec, v.summaryEmbedding as number[]),
      }))
      .filter((x) => x.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    return {
      target: {
        youtubeVideoId: target.youtubeVideoId,
        videoTitle: target.videoTitle,
      },
      count: scored.length,
      results: scored.map(({ v, score }) => ({
        youtubeVideoId: v.youtubeVideoId,
        documentId: v.documentId,
        videoTitle: v.videoTitle,
        videoAuthor: v.videoAuthor,
        score,
      })),
    };
  },
};
