/**
 * The Inbox install hint: it must only promise something the browser can do.
 * iOS has no Web Share Target support, so iPhone gets the Shortcut setup link.
 */
import { render, screen } from '@testing-library/react';
import { InstallShareHint } from '@/components/inbox/install-share-hint';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPADOS =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

function setBrowser(
  userAgent: string,
  options: { standalone?: boolean; displayModeStandalone?: boolean; touchPoints?: number } = {},
) {
  const { standalone = false, displayModeStandalone = false, touchPoints = 5 } = options;
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(window.navigator, 'standalone', { value: standalone, configurable: true });
  Object.defineProperty(window.navigator, 'maxTouchPoints', { value: touchPoints, configurable: true });
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches: displayModeStandalone && query.includes('display-mode: standalone'),
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe('InstallShareHint', () => {
  it('points iPhone Safari at the Shortcut setup instead of an install that cannot work', () => {
    setBrowser(IPHONE);
    render(<InstallShareHint />);

    expect(screen.getByRole('link', { name: /share Shortcut/i })).toHaveAttribute('href', '/share-from-phone');
    expect(screen.queryByText(/Install Tabi Dreams/)).not.toBeInTheDocument();
  });

  it('treats iPadOS Safari, which reports a desktop user agent, the same way', () => {
    setBrowser(IPADOS, { touchPoints: 5 });
    render(<InstallShareHint />);

    expect(screen.getByRole('link', { name: /share Shortcut/i })).toHaveAttribute('href', '/share-from-phone');
    expect(screen.queryByText(/Install Tabi Dreams/)).not.toBeInTheDocument();
  });

  it('keeps the install hint on Android Chrome', () => {
    setBrowser(ANDROID);
    render(<InstallShareHint />);

    expect(screen.getByText(/Install Tabi Dreams/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /share Shortcut/i })).not.toBeInTheDocument();
  });

  it('shows nothing once installed on iOS', () => {
    setBrowser(IPHONE, { standalone: true });
    const { container } = render(<InstallShareHint />);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing in standalone display mode', () => {
    setBrowser(ANDROID, { displayModeStandalone: true });
    const { container } = render(<InstallShareHint />);

    expect(container).toBeEmptyDOMElement();
  });
});
