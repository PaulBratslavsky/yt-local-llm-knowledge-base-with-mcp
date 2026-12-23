import { describe, expect, it } from 'vitest';
import { mapPool } from './map-pool';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('mapPool', () => {
  it('maps every item in order with at most `concurrency` running', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapPool([1, 2, 3, 4, 5], 2, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await tick();
      running -= 1;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50]);
    expect(peak).toBe(2);
  });

  it('starts no new item after the first failure and rejects with it', async () => {
    const started: number[] = [];
    const err = await mapPool([1, 2, 3, 4, 5, 6], 2, async (n) => {
      started.push(n);
      await tick();
      if (n === 1) throw new Error('chunk 1 failed');
      await tick();
      return n;
    }).catch((e) => e);
    expect((err as Error).message).toBe('chunk 1 failed');
    // Items 1 and 2 were running when 1 failed; nothing after them started.
    expect(started).toEqual([1, 2]);
  });

  it('aborts the signal it hands each item when one fails', async () => {
    const signals: AbortSignal[] = [];
    await mapPool([1, 2], 2, async (n, _i, signal) => {
      signals.push(signal);
      await tick();
      if (n === 1) throw new Error('x');
      await tick();
      return n;
    }).catch(() => {});
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it('reports progress counts that settle at zero in flight, even on failure', async () => {
    const seen: Array<{ done: number; inFlight: number }> = [];
    await mapPool(
      [1, 2, 3],
      2,
      async (n) => {
        await tick();
        if (n === 2) throw new Error('x');
        return n;
      },
      { onProgress: (p) => seen.push(p) },
    ).catch(() => {});
    expect(seen.at(-1)?.inFlight).toBe(0);
  });

  it('stops when the parent signal aborts', async () => {
    const parent = new AbortController();
    const started: number[] = [];
    const run = mapPool(
      [1, 2, 3, 4],
      1,
      async (n) => {
        started.push(n);
        if (n === 1) parent.abort();
        await tick();
        return n;
      },
      { signal: parent.signal },
    );
    await expect(run).rejects.toThrow();
    expect(started).toEqual([1]);
  });
});
