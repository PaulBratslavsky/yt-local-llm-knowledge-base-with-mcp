import { describe, expect, it } from 'vitest';
import {
  aggregateSignalScore,
  computeSignalScores,
  signalInputForTranscript,
} from './content-signals';
import {
  backfillScoreFromVerdict,
  computeFinalScore,
  deriveVerdictFromScore,
  FINAL_SCORE_WEIGHTS,
  scoresFromTranscript,
  VERDICT_THRESHOLD,
} from './scores';

// Three writers set the Content score — the summary save, the verdict-only
// re-rate and the signal recompute (single and bulk) — and one backfill
// fills rows missing it. They all go through this module, so changing the
// weights or a threshold changes them all.

const RAW = 'so the key idea here is that the model will cache the tokens um you know like basically';

describe('computeFinalScore', () => {
  it('blends signal and value by FINAL_SCORE_WEIGHTS', () => {
    expect(computeFinalScore(50, 80)).toBe(
      Math.round(FINAL_SCORE_WEIGHTS.signal * 80 + FINAL_SCORE_WEIGHTS.value * 50),
    );
  });

  it('falls back to whichever component exists', () => {
    expect(computeFinalScore(null, 64)).toBe(64);
    expect(computeFinalScore(42, undefined)).toBe(42);
    expect(computeFinalScore(null, null)).toBeNull();
  });
});

describe('verdict bands', () => {
  it('a backfilled score lands in its own verdict band', () => {
    for (const verdict of ['skip', 'skim', 'worth_it'] as const) {
      expect(deriveVerdictFromScore(backfillScoreFromVerdict(verdict))).toBe(verdict);
    }
  });

  it('the band edges match VERDICT_THRESHOLD', () => {
    expect(deriveVerdictFromScore(VERDICT_THRESHOLD.skip.max)).toBe('skip');
    expect(deriveVerdictFromScore(VERDICT_THRESHOLD.skim.min)).toBe('skim');
    expect(deriveVerdictFromScore(VERDICT_THRESHOLD.skim.max)).toBe('skim');
    expect(deriveVerdictFromScore(VERDICT_THRESHOLD.worth_it.min)).toBe('worth_it');
  });
});

describe('scoresFromTranscript', () => {
  it('computes the signal composite the way every writer used to, inline', () => {
    const input = signalInputForTranscript(RAW);
    const signalScores = computeSignalScores({
      rawText: RAW,
      cleanedText: input.cleanedText,
      wordCount: input.wordCount,
      durationSec: 30,
    });
    const signalScore = aggregateSignalScore(signalScores);

    expect(scoresFromTranscript({ rawText: RAW, durationSec: 30, valueScore: 70 })).toEqual({
      signalScores,
      signalScore,
      finalScore: computeFinalScore(70, signalScore),
    });
  });

  it('uses the composite as the final score when there is no value score', () => {
    const res = scoresFromTranscript({ rawText: RAW, durationSec: null, valueScore: null });
    expect(res.finalScore).toBe(res.signalScore);
  });
});
