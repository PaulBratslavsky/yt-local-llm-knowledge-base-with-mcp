// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const regenerateDigest = vi.fn();
vi.mock('#/data/server-functions/digests', () => ({
  regenerateDigest: (args: unknown) => regenerateDigest(args),
  saveDigest: vi.fn(),
  loadDigest: vi.fn(),
}));
vi.mock('#/data/server-functions/digest', () => ({ generateDigestArticle: vi.fn() }));
vi.mock('#/lib/services/digest-article', () => ({ generateAndSaveDigestArticle: vi.fn() }));
vi.mock('#/components/DigestChat', () => ({ DigestChat: () => null }));

import { DigestActionBar } from './DigestReport';
import type { Digest } from '#/lib/services/digest';
import type { StrapiVideo } from '#/lib/services/videos';

const emptyDigest = {
  description: '',
  overallTheme: '',
  bottomLine: '',
  sharedThemes: [],
  uniqueInsights: [],
  contradictions: [],
  viewingOrder: [],
};
const digest = { ...emptyDigest, title: 'Old digest' } as unknown as Digest;
const fresh = { ...emptyDigest, title: 'Fresh digest' } as unknown as Digest;
const videos = [
  { youtubeVideoId: 'aaaaaaaaaaa' },
  { youtubeVideoId: 'bbbbbbbbbbb' },
] as unknown as StrapiVideo[];

function renderBar(onRegenerated = vi.fn()) {
  render(
    <DigestActionBar
      digest={digest}
      videos={videos}
      article={null}
      savedDigest={{ documentId: 'dig1', articleMarkdown: null }}
      onSaved={vi.fn()}
      onRegenerated={onRegenerated}
    />,
  );
  return onRegenerated;
}

beforeEach(() => regenerateDigest.mockReset());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// On a saved digest, Regenerate re-ran the loader, which returned the saved
// digest again: the button looked like it worked and changed nothing.
describe('DigestActionBar — Regenerate', () => {
  it('synthesizes a fresh digest for the same videos and hands it back', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    regenerateDigest.mockResolvedValue({ status: 'ok', digest: fresh, videos });
    const onRegenerated = renderBar();

    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));

    await waitFor(() => expect(onRegenerated).toHaveBeenCalledWith(fresh, videos));
    expect(regenerateDigest).toHaveBeenCalledWith({
      data: { videoIds: ['aaaaaaaaaaa', 'bbbbbbbbbbb'] },
    });
  });

  it('asks first, and does nothing when the user cancels', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const onRegenerated = renderBar();

    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));

    expect(regenerateDigest).not.toHaveBeenCalled();
    expect(onRegenerated).not.toHaveBeenCalled();
  });

  it('shows the error and re-enables the button when it fails', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    regenerateDigest.mockRejectedValue(new Error('Ollama is not reachable'));
    const onRegenerated = renderBar();

    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));

    expect(await screen.findByText(/Ollama is not reachable/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Regenerate' }) as HTMLButtonElement).disabled).toBe(false);
    expect(onRegenerated).not.toHaveBeenCalled();
  });
});
