import { describe, expect, it, vi } from 'vitest';

// In dev, Vite reloads a changed server module, and module-level state
// starts empty while the old job is still running. The registry lives on
// globalThis so a reload can't start a second job for the same video.
describe('generation registry across a module reload', () => {
  it('still sees the job the previous copy of the module started', async () => {
    const first = await import('./generation-state');
    let finish!: () => void;
    const started = await first.ensureGenerationRunning(
      'reload01',
      () => new Promise((resolve) => (finish = () => resolve({ success: true, data: null }))),
    );
    expect(started.status).toBe('started');

    vi.resetModules();
    const second = await import('./generation-state');
    expect(second).not.toBe(first);
    const again = await second.ensureGenerationRunning('reload01', async () => ({
      success: true,
      data: null,
    }));
    expect(again.status).toBe('already_running');

    finish();
  });
});
