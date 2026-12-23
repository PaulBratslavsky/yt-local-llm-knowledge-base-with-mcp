// How a generation run ended, as data rather than a sentence.
//
// The pipeline used to return { success: false, error: string }, so a caller
// could not tell "Strapi is down" from "this video has no captions" from
// "Ollama isn't running" without matching error text — and "Strapi down"
// even read as "Video row not found". The bulk-add queue needs exactly that
// distinction: an environment problem pauses the queue, a video's own
// problem fails that video and moves on.
//
// The shape stays a ServiceResult (success: false, error) with a `kind`
// added, so existing callers that only read `error` keep working.

import { classifyOllamaError } from '#/lib/ai/ollama';
import type { TranscriptFetchReason } from './videos';

export type GenerationFailureKind =
  // Strapi could not be read or written (network, 5xx).
  | 'backend-unreachable'
  // No Video row for this id.
  | 'not-found'
  // The plugin could not get captions; `transcriptReason` says why.
  | 'transcript'
  | 'ollama-unreachable'
  | 'ollama-timeout'
  | 'model-missing'
  // The model answered, but not with something usable (bad JSON, schema).
  | 'model-output'
  // Strapi refused the write (4xx).
  | 'save-failed'
  // The run was cancelled.
  | 'aborted';

export type GenerationFailure = {
  success: false;
  kind: GenerationFailureKind;
  error: string;
  transcriptReason?: TranscriptFetchReason | null;
};

export type GenerationResult<T> = { success: true; data: T } | GenerationFailure;

const FROM_GATE = {
  unreachable: 'ollama-unreachable',
  timeout: 'ollama-timeout',
  'model-missing': 'model-missing',
  aborted: 'aborted',
  other: 'model-output',
} as const;

export function failureFromOllama(err: unknown, prefix: string): GenerationFailure {
  const message = err instanceof Error ? err.message : String(err);
  return {
    success: false,
    kind: FROM_GATE[classifyOllamaError(err)],
    error: `${prefix}: ${message}`,
  };
}

export function failureFromStrapi(status: number, error: string): GenerationFailure {
  return {
    success: false,
    kind: status === 0 || status >= 500 ? 'backend-unreachable' : 'save-failed',
    error,
  };
}

export function failureFromTranscript(
  status: number,
  reason: TranscriptFetchReason | null,
  error: string,
): GenerationFailure {
  if (status === 0) return { success: false, kind: 'backend-unreachable', error };
  return { success: false, kind: 'transcript', transcriptReason: reason, error };
}

// YouTube refusing the server (a bot wall, a rate limit, no network) fails
// every video the same way, so it counts as the environment, not the video.
const ENVIRONMENT_TRANSCRIPT_REASONS: ReadonlySet<TranscriptFetchReason> = new Set([
  'blocked',
  'rate_limited',
  'network',
]);

// True when the next video would fail the same way: Strapi, Ollama or
// YouTube is the problem, not this video. A queue should pause on these
// rather than mark the video failed.
export function isEnvironmentFailure(f: GenerationFailure): boolean {
  switch (f.kind) {
    case 'backend-unreachable':
    case 'ollama-unreachable':
    case 'model-missing':
      return true;
    case 'transcript':
      return f.transcriptReason != null && ENVIRONMENT_TRANSCRIPT_REASONS.has(f.transcriptReason);
    default:
      return false;
  }
}
