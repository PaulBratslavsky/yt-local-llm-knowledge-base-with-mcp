// The Content score's maths, in one place.
//
// Three writers set the score fields — the summary save (learning.ts), the
// verdict-only re-rate and the signal recompute, single and bulk
// (data/server-functions/videos.ts) — and a /settings backfill fills rows
// missing finalScore. Every one goes through this module, so a change to a
// weight or a threshold reaches all of them. After changing one, run the
// /settings backfill to rewrite stored rows.

import {
  aggregateSignalScore,
  computeSignalScores,
  signalInputForTranscript,
  type SignalScores,
} from './content-signals';
import type { WatchVerdict } from './videos';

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

// Signal sub-scores, their composite and the blended Content score for one
// transcript. rawText only: scoring must not depend on where the captions
// were split (see signalInputForTranscript).
export function scoresFromTranscript(input: {
  rawText: string | null | undefined;
  durationSec: number | null | undefined;
  valueScore: number | null | undefined;
}): { signalScores: SignalScores; signalScore: number; finalScore: number } {
  const rawText = input.rawText ?? '';
  const signalInput = signalInputForTranscript(rawText);
  const signalScores = computeSignalScores({
    rawText,
    cleanedText: signalInput.cleanedText,
    wordCount: signalInput.wordCount,
    durationSec: input.durationSec ?? null,
  });
  const signalScore = aggregateSignalScore(signalScores);
  const finalScore = computeFinalScore(input.valueScore, signalScore) ?? signalScore;
  return { signalScores, signalScore, finalScore };
}
