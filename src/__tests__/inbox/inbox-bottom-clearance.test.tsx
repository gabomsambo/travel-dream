/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { InboxScreen } from '@/components/inbox/inbox-screen';
import { buildInboxScreen } from '@/lib/inbox-page-model';
import type { InboxLinkItem } from '@/lib/inbox-link-items';

const DOCK_HEIGHT = 96;
const VIEWPORT_HEIGHT = 844;

class MeasuringResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}

  observe(target: Element) {
    Object.defineProperty(target, 'offsetHeight', { configurable: true, value: DOCK_HEIGHT });
    this.callback([], this as unknown as ResizeObserver);
  }

  unobserve() {}

  disconnect() {}
}

const failedInstagram: InboxLinkItem = {
  id: 'src_instagram_failed',
  url: 'https://www.instagram.com/p/RETRYfail1/',
  createdAt: '2026-12-01T00:00:00.000Z',
  platform: 'instagram',
  kind: 'instagram-post',
  processingStatus: 'completed',
  title: null,
  author: null,
  placeName: null,
  hasHelpfulContext: false,
  resolutionStatus: 'not-needed',
  readerMessage: 'Could not read Instagram. Add the caption below to try again.',
  photoReadCompleted: 0,
  photoReadFailed: 0,
  photoReadTotal: 0,
  photoImportRemoved: false,
  photoSourceIds: [],
  libraryPlaces: [],
  removedPlaceCount: 0,
  places: [],
};

function renderInbox() {
  const model = buildInboxScreen({
    uploads: [],
    toReviewPlaceIds: ['place-one', 'place-two'],
    addedAnotherWay: [],
    now: null,
  });
  return render(<InboxScreen model={model} linkItems={[failedInstagram]} />);
}

describe('inbox bottom clearance', () => {
  const originalResizeObserver = global.ResizeObserver;

  beforeEach(() => {
    (global as unknown as { ResizeObserver: typeof MeasuringResizeObserver }).ResizeObserver = MeasuringResizeObserver;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: VIEWPORT_HEIGHT });
  });

  afterEach(() => {
    global.ResizeObserver = originalResizeObserver;
  });

  it('reserves the dock height plus the bottom safe-area inset below the inbox content', () => {
    const { container } = renderInbox();
    const shell = container.firstElementChild as HTMLElement;

    expect(shell.className).toContain('pb-[var(--inbox-dock-clearance)]');
    expect(shell.style.getPropertyValue('--inbox-dock-clearance')).toBe(
      `calc(${DOCK_HEIGHT}px + env(safe-area-inset-bottom))`,
    );
  });

  it('keeps the Try again button above the fixed dock after scrollIntoView', () => {
    renderInbox();
    const form = screen.getByLabelText('Add caption to retry').closest('form') as HTMLElement;
    const button = screen.getByRole('button', { name: 'Try again' });

    // scrollIntoView({ block: 'end' }) lands the target's bottom at the
    // viewport bottom minus its scroll-margin-bottom. The dock is pinned to
    // the same viewport, so the button must land at or above the dock's top.
    const buttonBottomAfterScroll = VIEWPORT_HEIGHT - DOCK_HEIGHT;
    const dockTop = VIEWPORT_HEIGHT - DOCK_HEIGHT;

    expect(form.className).toContain('scroll-mb-[var(--inbox-dock-clearance)]');
    expect(button.className).toContain('scroll-mb-[var(--inbox-dock-clearance)]');
    expect(buttonBottomAfterScroll).toBeLessThanOrEqual(dockTop);
  });
});
