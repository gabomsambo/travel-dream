/** @jest-environment jsdom */
import { act, render, screen } from '@testing-library/react';
import { TikTokPhotoImportButton } from '@/components/inbox/tiktok-photo-import-button';

const mockRouter = { refresh: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

beforeEach(() => {
  jest.useFakeTimers();
  mockRouter.refresh.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

it('polls an import that was already running when the card mounted', () => {
  const requestedAt = new Date().toISOString();
  const { rerender } = render(
    <TikTokPhotoImportButton sourceId="src_link" status="importing" requestedAt={requestedAt} count={0} />,
  );
  expect(screen.getByRole('button', { name: 'Importing photos…' })).toBeDisabled();

  act(() => {
    jest.advanceTimersByTime(4_000);
  });
  expect(mockRouter.refresh).toHaveBeenCalled();

  rerender(
    <TikTokPhotoImportButton
      sourceId="src_link"
      status="imported"
      requestedAt={requestedAt}
      count={3}
      readTotal={3}
      readCompleted={1}
    />,
  );
  expect(screen.getByText('3 photos imported and queued to read.')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Reading photo 2 of 3');
});

it('drops the queued line once every imported photo has been read', () => {
  render(
    <TikTokPhotoImportButton
      sourceId="src_link"
      status="imported"
      count={2}
      readTotal={2}
      readCompleted={2}
    />,
  );

  expect(screen.queryByText('2 photos imported and queued to read.')).not.toBeInTheDocument();
  expect(screen.getByText('Photos read. They are attached to the places found in this TikTok post.')).toBeInTheDocument();
});
