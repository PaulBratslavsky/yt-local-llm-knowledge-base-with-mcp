// Rank → label for search and Related results. Browser-safe: no server
// imports (see ollama-client-bundle.guard.test.ts). Re-exported from
// services/embeddings.ts for server code.

export type MatchTier = 'top' | 'strong' | 'good' | 'related';

// Rank-only tier. After hybrid retrieval, the ranking order IS the signal —
// raw cosine score is not a good proxy for confidence because it's
// compressed (0.45–0.72 for good matches in nomic-embed-text) and hybrid
// ranks often differ from cosine ranks. A doc the system ranked #1 after
// BM25 + dense merge is the top match, even if its raw cosine was 0.47.
export function getMatchTier(rank: number, _score: number): MatchTier {
  if (rank === 0) return 'top';
  if (rank < 3) return 'strong';
  if (rank < 8) return 'good';
  return 'related';
}

export const MATCH_TIER_LABEL: Record<MatchTier, string> = {
  top: 'Top match',
  strong: 'Strong match',
  good: 'Good match',
  related: 'Related',
};
