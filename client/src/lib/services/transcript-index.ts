// Rebuilding a stored BM25 index in place.
//
// An index goes stale when the chunker or the tokenizer changes
// (CURRENT_INDEX_PARAMS). Before this existed the only way to refresh one
// was a full summary regenerate — an LLM pass and, on pre-cache rows, a
// YouTube fetch — for a change that touches neither. The raw caption
// segments are cached on the index itself, so a rebuild is local work.

import {
  buildBM25Index,
  chunkForRetrieval,
  makeSectionContextualizer,
  makeStoredIndex,
  prepareSegmentedTranscript,
  storedIndexStatus,
  type StoredIndexStatus,
  type StoredTranscriptIndex,
  type TimedTextSegment,
} from './transcript';
import type { StrapiVideo } from './videos';
import type { TranscriptChunk } from './bm25-core';

/** Version of how the app attaches summary sections to chunks before
 *  indexing (Contextual Retrieval). App-side only: the plugin builds its own
 *  model-free index and ignores this field, so bumping it needs no plugin
 *  release. 2 = each chunk gets the grounded section covering it (1, never
 *  stamped, gave every chunk section 0). */
export const SECTION_CONTEXT_VERSION = 2;

export type ContextualStoredIndex = StoredTranscriptIndex & { sectionContext: number };

/** A grounded summary section: `timeSec` is null/absent when BM25 could
 *  not place it, and then it anchors no chunk. */
export type ContextSection = { heading: string; body: string; timeSec?: number | null };

/** Build the stored, contextual BM25 index of a video: each chunk is
 *  tokenized with the section whose grounded start covers it. Generation
 *  and the /settings rebuild both go through here, so they score the same. */
export function buildContextualStoredIndex(
  chunks: TranscriptChunk[],
  sections: ContextSection[],
  extras: { rawSegments?: TimedTextSegment[]; durationSec?: number | null },
): ContextualStoredIndex {
  const bm25 = buildBM25Index(chunks, makeSectionContextualizer(sections));
  return { ...makeStoredIndex(bm25, extras), sectionContext: SECTION_CONTEXT_VERSION };
}

export type IndexRebuild =
  | { status: 'rebuilt'; index: StoredTranscriptIndex }
  | { status: 'unrecoverable'; reason: string };

type IndexLike = {
  rawSegments?: TimedTextSegment[] | null;
  durationSec?: number | null;
};

/** The stored index of a video, whatever state it is in. Current params
 *  but an older section context still counts as stale, so /settings
 *  rebuilds it. */
export function videoIndexStatus(video: StrapiVideo): StoredIndexStatus {
  const status = storedIndexStatus(video.transcriptSegments);
  if (status !== 'current') return status;
  const stored = video.transcriptSegments as { sectionContext?: unknown };
  return stored.sectionContext === SECTION_CONTEXT_VERSION ? 'current' : 'stale';
}

/** True when a stale/missing index can be rebuilt without re-fetching
 *  captions — i.e. the row cached its raw segments. */
export function canRebuildIndex(video: StrapiVideo): boolean {
  const stored = video.transcriptSegments as IndexLike | null | undefined;
  return Array.isArray(stored?.rawSegments) && stored.rawSegments.length > 0;
}

export function rebuildStoredIndex(video: StrapiVideo): IndexRebuild {
  const stored = video.transcriptSegments as IndexLike | null | undefined;
  const rawSegments = stored?.rawSegments;
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
    return {
      status: 'unrecoverable',
      reason:
        'No cached caption segments on this row — needs a full regenerate to refetch them.',
    };
  }

  const prepared = prepareSegmentedTranscript(rawSegments);
  const chunks = chunkForRetrieval(prepared, stored?.durationSec ?? null);
  if (chunks.length === 0) {
    return { status: 'unrecoverable', reason: 'Cached segments produced no chunks.' };
  }

  // The sections on the row carry the timecodes generation grounded them
  // at; same builder as generation, so a rebuilt index scores the same.
  const sections = (video.sections ?? []).map((s) => ({
    heading: s.heading,
    body: s.body,
    timeSec: s.timeSec ?? null,
  }));

  return {
    status: 'rebuilt',
    index: buildContextualStoredIndex(chunks, sections, {
      rawSegments,
      durationSec: stored?.durationSec ?? null,
    }),
  };
}
