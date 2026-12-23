import { describe, expect, it } from 'vitest';
import { settle } from './settle';

// Server functions report expected failures as { status: 'error' } but
// throw on a network error or a validation failure. A component that did
// `setBusy(true); const res = await fn(); setBusy(false)` then never reached
// setBusy(false): the button stayed on "Saving…" for good and the error was
// an unhandled rejection the user never saw. settle turns the throw into the
// error result the caller already renders.
describe('settle', () => {
  it('passes a result through unchanged', async () => {
    const ok = { status: 'ok' as const, id: 'a' };
    await expect(settle(Promise.resolve(ok))).resolves.toBe(ok);
  });

  it('turns a thrown Error into an error result carrying its message', async () => {
    await expect(settle(Promise.reject(new Error('Failed to fetch')))).resolves.toEqual({
      status: 'error',
      error: 'Failed to fetch',
    });
  });

  it('gives a generic message when the throw carries none', async () => {
    await expect(settle(Promise.reject('boom'))).resolves.toEqual({
      status: 'error',
      error: 'Something went wrong. Try again.',
    });
  });
});
