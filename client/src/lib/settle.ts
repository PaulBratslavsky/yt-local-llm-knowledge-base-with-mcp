/** The error branch every server-function result union shares. */
export type ErrorResult = { status: 'error'; error: string };

/** Await a server-function call, turning a throw (network error, failed
 *  validation) into the `{ status: 'error' }` result the caller already
 *  handles. Without it, a component that clears its busy flag after the
 *  await never reaches that line when the call throws, and the button stays
 *  on "Saving…" for good. */
export async function settle<T>(call: Promise<T>): Promise<T | ErrorResult> {
  try {
    return await call;
  } catch (err) {
    return {
      status: 'error',
      error: err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.',
    };
  }
}
