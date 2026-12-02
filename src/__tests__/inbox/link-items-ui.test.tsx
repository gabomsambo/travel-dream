/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { InboxPageClient } from '@/components/inbox/inbox-page-client';
import { InboxScreen } from '@/components/inbox/inbox-screen';
import { buildInboxScreen } from '@/lib/inbox-page-model';
import type { InboxLinkItem } from '@/lib/inbox-link-items';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    prefetch: jest.fn(),
    back: jest.fn(),
    forward: jest.fn(),
    refresh: mockRefresh,
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '',
}));

const noContextLink: InboxLinkItem = {
  id: 'src_link_1',
  url: 'https://www.tiktok.com/t/ZPLaXhYUP/',
  createdAt: '2026-10-20T12:00:00.000Z',
  platform: 'tiktok',
  kind: 'tiktok-short',
  processingStatus: 'completed',
  title: null,
  author: null,
  placeName: null,
  hasHelpfulContext: false,
  resolutionStatus: 'unresolved',
  photoReadCompleted: 0,
  photoReadFailed: 0,
  photoReadTotal: 0,
  photoImportRemoved: false,
  photoSourceIds: [],
  libraryPlaces: [],
  removedPlaceCount: 0,
  places: [],
};

it('shows a TikTok label and updated caption guidance', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  render(<InboxScreen model={model} linkItems={[noContextLink]} />);

  expect(screen.getByText('TikTok · shared link')).toBeInTheDocument();
  expect(screen.getByText('We read TikTok captions automatically. Add photos from your gallery if they show more places.')).toBeInTheDocument();
  expect(screen.getByText('This short link could not be expanded, but it is saved.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open link' })).toHaveAttribute('href', noContextLink.url);
  expect(screen.getByRole('button', { name: 'Save a link' })).toBeInTheDocument();
});

it('shows the Instagram label and active read status without a stale failure line or retry', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const instagram: InboxLinkItem = {
    ...noContextLink,
    id: 'src_instagram',
    url: 'https://www.instagram.com/reel/C8abcDEFghi/',
    platform: 'instagram',
    kind: 'instagram-reel',
    processingStatus: 'queued',
    readerMessage: 'Could not read Instagram. Add the caption below to try again.',
    resolutionStatus: 'not-needed',
  };
  render(<InboxScreen model={model} linkItems={[instagram]} />);

  expect(screen.getByText('Instagram · reel')).toBeInTheDocument();
  expect(screen.getByText('Reading Instagram post…')).toBeInTheDocument();
  expect(screen.queryByText('Could not read Instagram. Add the caption below to try again.')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Add caption to retry')).not.toBeInTheDocument();
});

it('shows the Instagram caption fallback once the read is blocked', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const instagram: InboxLinkItem = {
    ...noContextLink,
    id: 'src_instagram_blocked',
    url: 'https://www.instagram.com/reel/C8abcDEFghi/',
    platform: 'instagram',
    kind: 'instagram-reel',
    processingStatus: 'completed',
    readerMessage: 'Could not read Instagram. Add the caption below to try again.',
    resolutionStatus: 'not-needed',
  };
  render(<InboxScreen model={model} linkItems={[instagram]} />);

  expect(screen.getByText('Could not read Instagram. Add the caption below to try again.')).toBeInTheDocument();
  expect(screen.getByLabelText('Add caption to retry')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
});

it('resubmits the same Instagram link with the added caption', async () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const instagram: InboxLinkItem = {
    ...noContextLink,
    id: 'src_instagram_retry',
    url: 'https://www.instagram.com/p/C8abcDEFghi/',
    platform: 'instagram',
    kind: 'instagram-post',
    processingStatus: 'completed',
    readerMessage: 'Could not read Instagram. Add the caption below to try again.',
    resolutionStatus: 'not-needed',
  };
  const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ duplicate: true }) });
  const originalFetch = global.fetch;
  global.fetch = fetchMock;
  try {
    render(<InboxScreen model={model} linkItems={[instagram]} />);
    fireEvent.change(screen.getByLabelText('Add caption to retry'), {
      target: { value: 'Convent of Christ in Tomar' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/inbox/links', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ url: instagram.url, caption: 'Convent of Christ in Tomar' }),
    })));
    expect(await screen.findByRole('status')).toHaveTextContent('Caption saved. Reading the post again…');
  } finally {
    global.fetch = originalFetch;
  }
});

it('hides the failed-read message after the link has places', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const instagram: InboxLinkItem = {
    ...noContextLink,
    id: 'src_instagram_found',
    platform: 'instagram',
    kind: 'instagram-post',
    processingStatus: 'completed',
    readerMessage: 'Could not read Instagram. Add the caption below to try again.',
    resolutionStatus: 'not-needed',
    places: [{ id: 'place-one', name: 'Convent of Christ', status: 'inbox' }],
  };
  render(<InboxScreen model={model} linkItems={[instagram]} />);
  expect(screen.queryByText('Could not read Instagram. Add the caption below to try again.')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Add caption to retry')).not.toBeInTheDocument();
});

it('offers the photo import for a post the reader detected as a carousel', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const carousel: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_2',
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
  };
  render(<InboxScreen model={model} linkItems={[carousel]} />);

  expect(screen.getByRole('button', { name: 'Import photos to find places' })).toBeInTheDocument();
});

it('waits for the post read before offering the photo import', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const reading: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_reading',
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
    processingStatus: 'queued',
  };
  render(<InboxScreen model={model} linkItems={[reading]} />);

  expect(screen.queryByRole('button', { name: 'Import photos to find places' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Still reading this post…' })).toBeDisabled();
});

it('keeps the photo import gated while the post is stalled and waiting for its retry', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const stalled: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_stalled',
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
    processingStatus: 'stalled',
  };
  render(<InboxScreen model={model} linkItems={[stalled]} />);

  expect(screen.getByText('Still trying to read this link. It will retry automatically.')).toBeInTheDocument();
  expect(screen.queryByText('Reading the link and its saved text.')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Import photos to find places' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Still reading this post…' })).toBeDisabled();
});

it('keeps refreshing the inbox while a saved link is stalled', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const stalled: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_stalled_refresh',
    processingStatus: 'stalled',
  };
  jest.useFakeTimers();
  try {
    mockRefresh.mockClear();
    const stalledView = render(<InboxScreen model={model} linkItems={[stalled]} />);
    jest.advanceTimersByTime(5000);
    expect(mockRefresh).toHaveBeenCalled();
    stalledView.unmount();
    mockRefresh.mockClear();

    const settledView = render(
      <InboxScreen model={model} linkItems={[{ ...noContextLink, id: 'src_link_settled', processingStatus: 'completed' }]} />,
    );
    jest.advanceTimersByTime(15000);
    expect(mockRefresh).not.toHaveBeenCalled();
    settledView.unmount();
  } finally {
    jest.useRealTimers();
  }
});

it('keeps showing an existing import while the post is re-read', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const running: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_running_again',
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
    processingStatus: 'queued',
    photoImportStatus: 'importing',
    photoImportRequestedAt: new Date().toISOString(),
  };
  render(<InboxScreen model={model} linkItems={[running]} />);

  expect(screen.getByRole('button', { name: 'Importing photos…' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Still reading this post…' })).not.toBeInTheDocument();
});

it('keeps the photo import gated while a re-read follows a failed import', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const failed: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_failed_again',
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
    processingStatus: 'queued',
    photoImportStatus: 'failed',
  };
  render(<InboxScreen model={model} linkItems={[failed]} />);

  expect(screen.getByRole('button', { name: 'Still reading this post…' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Import photos to find places' })).not.toBeInTheDocument();
});

it('keeps the photo import gated while a re-read follows a stale import', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const stale: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_stale_again',
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
    processingStatus: 'stalled',
    photoImportStatus: 'importing',
    photoImportRequestedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
  };
  render(<InboxScreen model={model} linkItems={[stale]} />);

  expect(screen.getByRole('button', { name: 'Still reading this post…' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Import photos to find places' })).not.toBeInTheDocument();
});

it('still reports an already imported photo set while the post is re-read', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const imported: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_imported_again',
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
    processingStatus: 'queued',
    photoImportStatus: 'imported',
    photoImportCount: 2,
  };
  render(<InboxScreen model={model} linkItems={[imported]} />);

  expect(screen.getByText('2 photos imported and queued to read.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Still reading this post…' })).not.toBeInTheDocument();
});

it('shows existing Library places linked from a saved social link', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const linked: InboxLinkItem = {
    ...noContextLink,
    title: 'Cancún hotel video',
    places: [{ id: 'inbox-place', name: 'Cancún', status: 'inbox' }],
    libraryPlaces: [{ id: 'library-place', name: 'Mexico City' }],
  };
  render(<InboxScreen model={model} linkItems={[linked]} />);
  expect(screen.getByText(/Also linked to 1 place already in your Library: Mexico City/)).toBeInTheDocument();
});

it('distinguishes removed places from places that were never found', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  render(<InboxScreen model={model} linkItems={[{ ...noContextLink, removedPlaceCount: 2 }]} />);
  expect(screen.getByText('2 places were removed.')).toBeInTheDocument();
  expect(screen.queryByText('No places found yet.')).not.toBeInTheDocument();
});

it('hides the photo import for a post that is not a carousel', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const video: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_3',
    kind: 'tiktok-video',
    contentKind: 'video',
    resolutionStatus: 'not-needed',
  };
  render(<InboxScreen model={model} linkItems={[video]} />);

  expect(screen.queryByRole('button', { name: 'Import photos to find places' })).not.toBeInTheDocument();
});

it('keeps the photo import disabled only while an import is recent enough to still be running', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const importing: InboxLinkItem = {
    ...noContextLink,
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
    photoImportStatus: 'importing',
  };
  render(
    <InboxScreen
      model={model}
      linkItems={[
        { ...importing, id: 'src_link_running', photoImportRequestedAt: new Date(Date.now() - 60_000).toISOString() },
        // Its request was killed before it could record an outcome.
        { ...importing, id: 'src_link_stale', photoImportRequestedAt: new Date(Date.now() - 11 * 60_000).toISOString() },
      ]}
    />,
  );

  expect(screen.getByRole('button', { name: 'Importing photos…' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Import photos to find places' })).toBeEnabled();
});

it('shows carousel photo reading progress and removal controls', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const carousel: InboxLinkItem = {
    ...noContextLink,
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
  };
  render(
    <InboxScreen
      model={model}
      linkItems={[
        { ...carousel, id: 'src_link_offered' },
        { ...carousel, id: 'src_link_done', photoImportStatus: 'imported', photoImportCount: 3, photoSourceIds: ['photo-1', 'photo-2', 'photo-3'] },
      ]}
    />,
  );

  expect(screen.getByRole('button', { name: 'Import photos to find places' })).toBeInTheDocument();
  expect(screen.getByText('3 photos imported and queued to read.')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Reading photo 1 of 3');
  expect(screen.getByRole('button', { name: 'Remove link and imported photos' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove imported photos' })).toBeInTheDocument();
});

it('returns to the import button once a removal clears the saved link import', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const carousel: InboxLinkItem = {
    ...noContextLink,
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
  };
  const imported: InboxLinkItem = {
    ...carousel,
    id: 'src_link_removed_live',
    photoImportStatus: 'imported',
    photoImportCount: 2,
    photoSourceIds: ['photo-1', 'photo-2'],
    photoReadTotal: 2,
    photoReadCompleted: 2,
  };
  const { rerender } = render(<InboxScreen model={model} linkItems={[imported]} />);
  expect(screen.getByText('Photos read. They are attached to the places found in this TikTok post.')).toBeInTheDocument();

  rerender(
    <InboxScreen
      model={model}
      linkItems={[{
        ...imported,
        photoImportStatus: null,
        photoImportCount: 0,
        photoSourceIds: [],
        photoReadTotal: 0,
        photoReadCompleted: 0,
      }]}
    />,
  );

  expect(screen.getByRole('button', { name: 'Import photos to find places' })).toBeEnabled();
  expect(screen.queryByText(/imported and queued to read/)).not.toBeInTheDocument();
});

it('reports when imported photos were removed from the saved link', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const carousel: InboxLinkItem = {
    ...noContextLink,
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
    photoImportStatus: 'imported',
    photoImportRemoved: true,
    photoImportCount: 0,
  };
  render(<InboxScreen model={model} linkItems={[carousel]} />);
  expect(screen.getByText('Imported photos removed from your Inbox. Places keep any photos already added to them.')).toBeInTheDocument();
  expect(screen.queryByText('0 photos imported and queued to read.')).not.toBeInTheDocument();
});

it('reports photos that failed to read as not attached, not as read', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const carousel: InboxLinkItem = {
    ...noContextLink,
    kind: 'tiktok-video',
    contentKind: 'photo',
    resolutionStatus: 'not-needed',
    photoImportStatus: 'imported',
    photoImportCount: 2,
    photoSourceIds: ['photo-1', 'photo-2'],
    photoReadTotal: 2,
    photoReadFailed: 2,
  };
  render(<InboxScreen model={model} linkItems={[carousel]} />);

  expect(screen.getByRole('status')).toHaveTextContent('2 photos could not be read and were not attached to any place.');
  expect(screen.queryByText('Photos read. They are attached to the places found in this TikTok post.')).not.toBeInTheDocument();
});

it('counts places from saved links in the Inbox review set', () => {
  const linked: InboxLinkItem = {
    ...noContextLink,
    id: 'src_link_review',
    places: [
      { id: 'inbox-place', name: 'Cancún', status: 'inbox' },
      { id: 'library-place', name: 'Mexico City', status: 'library' },
    ],
  };

  render(<InboxPageClient uploads={[]} toReviewPlaceIds={[]} addedAnotherWay={[]} linkItems={[linked]} />);

  expect(screen.getByRole('heading', { name: '1 new place to review' })).toBeInTheDocument();
  expect(screen.getAllByRole('link', { name: 'Review 1 place' }).length).toBeGreaterThan(0);
  expect(screen.getByText('From TikTok link · 1 place ready to review.')).toBeInTheDocument();
  expect(screen.queryByText('Your screenshots come back here as places.')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Choose screenshots' })).not.toBeInTheDocument();
  expect(screen.queryByText('Added another way')).not.toBeInTheDocument();
});

it('highlights the link that was just shared and says it was saved', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  const other: InboxLinkItem = { ...noContextLink, id: 'src_link_other' };
  const { container } = render(
    <InboxScreen model={model} linkItems={[noContextLink, other]} highlightLinkId="src_link_1" shareNotice="saved" />,
  );

  expect(screen.getByRole('status')).toHaveTextContent('Saved to your Inbox.');
  const shared = container.querySelector('#link-src_link_1');
  expect(shared).toHaveAttribute('aria-current', 'true');
  expect(container.querySelector('#link-src_link_other')).not.toHaveAttribute('aria-current');
});

it('explains a share that saved nothing', () => {
  const model = buildInboxScreen({ uploads: [], toReviewPlaceIds: [], addedAnotherWay: [], now: null });
  render(<InboxScreen model={model} linkItems={[]} shareNotice="unsupported" />);
  expect(screen.getByRole('status')).toHaveTextContent('only TikTok and Instagram links');
});
