// A small worker pool for the map step of map-reduce (and any other
// "do this to every item, a few at a time" loop that calls Ollama).
//
// What the hand-rolled pools it replaces got wrong:
// - After one item failed, the other workers kept starting new items, so
//   Ollama stayed busy with a job that had already failed.
// - The in-flight counter was decremented on the success path only.
//
// Here the first failure aborts the signal every running item holds and
// stops new items from starting; counters are kept in `finally`.

export type MapPoolProgress = { done: number; inFlight: number; total: number };

export async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number, signal: AbortSignal) => Promise<R>,
  opts: { signal?: AbortSignal; onProgress?: (p: MapPoolProgress) => void } = {},
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  const stop = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, stop.signal]) : stop.signal;
  let cursor = 0;
  let done = 0;
  let inFlight = 0;
  let firstError: unknown;

  const report = () => opts.onProgress?.({ done, inFlight, total: items.length });

  const worker = async () => {
    while (!signal.aborted) {
      const i = cursor;
      cursor += 1;
      if (i >= items.length) return;
      inFlight += 1;
      report();
      try {
        out[i] = await fn(items[i], i, signal);
        done += 1;
      } catch (err) {
        if (firstError === undefined) firstError = err;
        stop.abort(err);
        return;
      } finally {
        inFlight -= 1;
        report();
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker),
  );
  if (firstError !== undefined) throw firstError;
  if (signal.aborted) throw signal.reason ?? new Error('aborted');
  return out;
}
