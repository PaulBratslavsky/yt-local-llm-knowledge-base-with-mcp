import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The /learn page polls every 3 s while a summary is pending, and each poll
// nudges the job. Nudging must cost nothing while the job runs: it used to
// re-read the full Video row (transcript, index and vectors) from Strapi
// on every poll.

vi.mock('./learning', () => ({ generateVideoSummary: vi.fn() }));

import { ensureGenerationRunning, clearRecentFailure } from './generation-state';
import { generateVideoSummary } from './learning';
import { nudgeSummaryJob } from './summary-jobs';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(generateVideoSummary).mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('nudgeSummaryJob', () => {
  it('makes no Strapi request while the job is already running', async () => {
    let finish!: () => void;
    await ensureGenerationRunning(
      'nudge01',
      () => new Promise((r) => (finish = () => r({ success: true, data: null }))),
    );
    const res = await nudgeSummaryJob('nudge01');
    expect(res).toEqual({ status: 'running' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(generateVideoSummary).not.toHaveBeenCalled();
    finish();
  });

  it('starts the job when none is running', async () => {
    vi.mocked(generateVideoSummary).mockResolvedValue({ success: true, data: {} as never });
    const res = await nudgeSummaryJob('nudge02');
    expect(res).toEqual({ status: 'running' });
    await new Promise((r) => setTimeout(r, 0));
    expect(generateVideoSummary).toHaveBeenCalledWith('nudge02', { mode: undefined });
  });

  it('reports a recent failure with its kind', async () => {
    vi.mocked(generateVideoSummary).mockResolvedValue({
      success: false,
      kind: 'model-missing',
      error: "model 'x' not found",
    });
    await nudgeSummaryJob('nudge03');
    await new Promise((r) => setTimeout(r, 0));
    const res = await nudgeSummaryJob('nudge03');
    expect(res).toEqual({ status: 'error', error: "model 'x' not found", kind: 'model-missing' });
    clearRecentFailure('nudge03');
  });
});
