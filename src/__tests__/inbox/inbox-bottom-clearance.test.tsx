/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { InboxScreen } from '@/components/inbox/inbox-screen';
import { buildInboxScreen } from '@/lib/inbox-page-model';
import type { InboxLinkItem } from '@/lib/inbox-link-items';

const DOCK_HEIGHT = 96;
const VIEWPORT_HEIGHT = 844;
const CONTENT_BOTTOM = 1800;
const FORM_BOTTOM_PADDING = 12;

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

function lengthInPixels(raw: string): number {
  const value = raw.trim();
  const calc = /^calc\(\s*([\d.]+)px\s*\+\s*env\([^)]*\)\s*\)$/.exec(value);
  if (calc) return Number(calc[1]);
  const plain = /^([\d.]+)px$/.exec(value);
  if (plain) return Number(plain[1]);
  throw new Error(`Unsupported CSS length: ${raw}`);
}

function resolveLength(element: Element, value: string): number {
  const variable = /^var\((--[\w-]+)\)$/.exec(value.trim());
  if (!variable) return lengthInPixels(value);
  for (let node: Element | null = element; node; node = node.parentElement) {
    const raw = (node as HTMLElement).style?.getPropertyValue(variable[1]).trim();
    if (raw) return lengthInPixels(raw);
  }
  throw new Error(`Unresolved custom property: ${variable[1]}`);
}

function utilityLength(element: Element, prefix: string): number {
  for (const token of element.classList) {
    if (token.startsWith(`${prefix}[`) && token.endsWith(']')) {
      return resolveLength(element, token.slice(prefix.length + 1, -1));
    }
  }
  return 0;
}

// scrollIntoView({ block: 'end' }) aligns the element's bottom to the viewport
// bottom minus its scroll-margin-bottom, clamped by how far the document can
// scroll. Document height includes the shell's bottom padding, which is what
// lets the retry form clear the fixed dock instead of stopping under it.
function viewportBottomAfterScrollIntoView({
  elementBottom,
  paddingBottom,
  scrollMarginBottom,
}: {
  elementBottom: number;
  paddingBottom: number;
  scrollMarginBottom: number;
}): number {
  const documentHeight = CONTENT_BOTTOM + paddingBottom;
  const maxScrollTop = Math.max(0, documentHeight - VIEWPORT_HEIGHT);
  const requestedScrollTop = elementBottom + scrollMarginBottom - VIEWPORT_HEIGHT;
  const scrollTop = Math.min(Math.max(0, requestedScrollTop), maxScrollTop);
  return elementBottom - scrollTop;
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

  it('reserves the measured dock height plus the bottom safe-area inset below the inbox content', () => {
    const { container } = renderInbox();
    const shell = container.firstElementChild as HTMLElement;

    expect(utilityLength(shell, 'pb-')).toBe(DOCK_HEIGHT);
    expect(shell.style.getPropertyValue('--inbox-dock-clearance')).toBe(
      `calc(${DOCK_HEIGHT}px + env(safe-area-inset-bottom))`,
    );
  });

  it('keeps the retry form and its Try again button above the fixed dock after scrollIntoView', () => {
    const { container } = renderInbox();
    const shell = container.firstElementChild as HTMLElement;
    const dock = shell.lastElementChild as HTMLElement;
    const form = screen.getByLabelText('Add caption to retry').closest('form') as HTMLElement;
    const button = screen.getByRole('button', { name: 'Try again' });

    const dockTop = VIEWPORT_HEIGHT - dock.offsetHeight;
    const paddingBottom = utilityLength(shell, 'pb-');
    const formScrollMargin = utilityLength(form, 'scroll-mb-');
    const buttonScrollMargin = utilityLength(button, 'scroll-mb-');

    expect(paddingBottom).toBe(dock.offsetHeight);
    expect(formScrollMargin).toBe(dock.offsetHeight);
    expect(buttonScrollMargin).toBe(dock.offsetHeight);

    const formBottom = viewportBottomAfterScrollIntoView({
      elementBottom: CONTENT_BOTTOM,
      paddingBottom,
      scrollMarginBottom: formScrollMargin,
    });
    expect(formBottom).toBeLessThanOrEqual(dockTop);

    const buttonBottom = viewportBottomAfterScrollIntoView({
      elementBottom: CONTENT_BOTTOM - FORM_BOTTOM_PADDING,
      paddingBottom,
      scrollMarginBottom: buttonScrollMargin,
    });
    expect(buttonBottom).toBeLessThanOrEqual(dockTop);

    const beforeFix = viewportBottomAfterScrollIntoView({
      elementBottom: CONTENT_BOTTOM - FORM_BOTTOM_PADDING,
      paddingBottom: 0,
      scrollMarginBottom: 0,
    });
    expect(beforeFix).toBeGreaterThan(dockTop);
  });
});
