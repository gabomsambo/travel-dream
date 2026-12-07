/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TikTokPhotoImportButton } from '@/components/inbox/tiktok-photo-import-button';

const mockStartPhotoImport = jest.fn();
const mockObserveSession = jest.fn();
const mockDismissActivity = jest.fn();
jest.mock('@/components/activity/activity-provider', () => ({
  useActivityJobs: () => ({
    startPhotoImport: mockStartPhotoImport,
    observeSession: mockObserveSession,
    dismissActivity: mockDismissActivity,
  }),
}));

const mockRouter = { refresh: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

beforeEach(() => {
  jest.useFakeTimers();
  mockRouter.refresh.mockClear();
  (global.fetch as jest.Mock).mockReset();
  mockStartPhotoImport.mockReset().mockReturnValue('pending-photo-import');
  mockObserveSession.mockReset();
  mockDismissActivity.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

it('registers activity before the import request resolves and hands off to its session', async () => {
  let resolveResponse: ((response: Response) => void) | undefined;
  (global.fetch as jest.Mock).mockReturnValue(new Promise<Response>((resolve) => {
    resolveResponse = resolve;
  }));
  render(<TikTokPhotoImportButton sourceId="src_link" status={null} />);

  fireEvent.click(screen.getByRole('button', { name: 'Import photos to find places' }));
  expect(mockStartPhotoImport).toHaveBeenCalledTimes(1);
  expect(mockObserveSession).not.toHaveBeenCalled();

  await act(async () => {
    resolveResponse?.({
      ok: true,
      json: async () => ({ imported: 8, sessionId: 'session_tiktok_photos' }),
    } as Response);
  });

  await waitFor(() => expect(mockObserveSession).toHaveBeenCalledWith(
    'session_tiktok_photos',
    'tiktok-photo-import',
    'pending-photo-import',
  ));
  expect(mockDismissActivity).not.toHaveBeenCalled();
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
