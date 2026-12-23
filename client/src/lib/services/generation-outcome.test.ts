import { describe, expect, it } from 'vitest';
import { OllamaCallError } from '#/lib/ai/ollama';
import {
  failureFromOllama,
  failureFromStrapi,
  failureFromTranscript,
  isEnvironmentFailure,
} from './generation-outcome';

describe('failureFromOllama', () => {
  it.each([
    ['unreachable', 'ollama-unreachable'],
    ['timeout', 'ollama-timeout'],
    ['model-missing', 'model-missing'],
    ['aborted', 'aborted'],
    ['other', 'model-output'],
  ] as const)('gate kind %s → %s', (gateKind, kind) => {
    const f = failureFromOllama(new OllamaCallError(gateKind, 'x'), 'Map step failed');
    expect(f).toEqual({ success: false, kind, error: 'Map step failed: x' });
  });

  it('treats an unclassified error (a schema mismatch) as bad model output', () => {
    expect(failureFromOllama(new Error('Structured output generation failed'), 'Reduce step failed').kind).toBe(
      'model-output',
    );
  });
});

describe('failureFromStrapi', () => {
  it.each([
    [0, 'backend-unreachable'],
    [502, 'backend-unreachable'],
    [503, 'backend-unreachable'],
    [400, 'save-failed'],
    [413, 'save-failed'],
  ])('status %i → %s', (status, kind) => {
    expect(failureFromStrapi(status, 'e').kind).toBe(kind);
  });
});

describe('failureFromTranscript', () => {
  it('keeps the plugin’s reason', () => {
    expect(failureFromTranscript(404, 'no_captions', 'No captions')).toEqual({
      success: false,
      kind: 'transcript',
      transcriptReason: 'no_captions',
      error: 'No captions',
    });
  });

  it('reads an unreachable Strapi as the backend, not the video', () => {
    expect(failureFromTranscript(0, null, 'fetch failed').kind).toBe('backend-unreachable');
  });
});

// The bulk-add queue pauses on these instead of counting the video as failed:
// they would fail the next video too.
describe('isEnvironmentFailure', () => {
  it.each([
    [{ kind: 'backend-unreachable' }, true],
    [{ kind: 'ollama-unreachable' }, true],
    [{ kind: 'model-missing' }, true],
    [{ kind: 'transcript', transcriptReason: 'blocked' }, true],
    [{ kind: 'transcript', transcriptReason: 'rate_limited' }, true],
    [{ kind: 'transcript', transcriptReason: 'network' }, true],
    [{ kind: 'transcript', transcriptReason: 'no_captions' }, false],
    [{ kind: 'ollama-timeout' }, false],
    [{ kind: 'model-output' }, false],
    [{ kind: 'save-failed' }, false],
    [{ kind: 'not-found' }, false],
  ] as const)('%o → %s', (failure, expected) => {
    expect(isEnvironmentFailure({ success: false, error: 'e', ...failure })).toBe(expected);
  });
});
