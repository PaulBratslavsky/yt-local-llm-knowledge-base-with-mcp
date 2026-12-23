import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
fetchVideoByVideoIdService
} from '#/lib/services/videos';
import {
askAboutVideoService,type ChatMessage
} from '#/lib/services/learning';
import {
extractCitationsWithEvidence,
loadStoredIndex,
type EvidenceCitation,
} from '#/lib/services/transcript';


// =============================================================================
// Chat about a video
// =============================================================================

const ChatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(4000),
});

const AskAboutVideoSchema = z.object({
  videoId: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[\w-]+$/),
  messages: z.array(ChatMessageSchema).min(1).max(30),
});

export type AskAboutVideoResult =
  | { status: 'ok'; reply: string }
  | { status: 'not_ready' }
  | { status: 'error'; error: string };

export const askAboutVideo = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof AskAboutVideoSchema>) =>
    AskAboutVideoSchema.parse(data),
  )
  .handler(async ({ data }): Promise<AskAboutVideoResult> => {
    const video = await fetchVideoByVideoIdService(data.videoId);
    if (!video || video.summaryStatus !== 'generated') return { status: 'not_ready' };

    const result = await askAboutVideoService(video, data.messages as ChatMessage[]);
    if (!result.success) return { status: 'error', error: result.error };
    return { status: 'ok', reply: result.data };
  });

// =============================================================================
// Chat response evidence
//
// Given a completed chat response text, returns every timecode citation the
// model produced alongside the actual transcript chunk that best grounds
// each one. The chat UI renders these as expandable accordions below the
// assistant message so the user can verify each citation against the real
// source text rather than trust a raw `[mm:ss]` chip.
// =============================================================================

const ChatEvidenceSchema = z.object({
  videoId: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[\w-]+$/),
  responseText: z.string().min(1).max(50_000),
});

export const getChatResponseEvidence = createServerFn({ method: 'POST' })
  .validator((data: z.input<typeof ChatEvidenceSchema>) =>
    ChatEvidenceSchema.parse(data),
  )
  .handler(async ({ data }): Promise<EvidenceCitation[]> => {
    const video = await fetchVideoByVideoIdService(data.videoId);
    const stored = video ? loadStoredIndex(video.transcriptSegments) : null;
    if (!stored) return [];
    return extractCitationsWithEvidence(data.responseText, stored.bm25);
  });
