/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SaveLinkForm } from '@/components/mass-upload/save-link-form';

it('tells TikTok users the caption is read automatically', () => {
  render(<SaveLinkForm onSaved={jest.fn()} />);

  fireEvent.change(screen.getByLabelText('TikTok or Instagram link'), {
    target: { value: 'https://www.tiktok.com/@cafe/video/7412345678901234567' },
  });

  expect(screen.getByText('We read TikTok captions automatically, so you rarely need to add anything here.')).toBeInTheDocument();
  expect(screen.queryByText('Add the caption if you can; place names are often there.')).not.toBeInTheDocument();
});

it('asks Instagram users to add the caption when they can', () => {
  render(<SaveLinkForm onSaved={jest.fn()} />);

  fireEvent.change(screen.getByLabelText('TikTok or Instagram link'), {
    target: { value: 'https://www.instagram.com/reel/C8abcDEFghi/' },
  });

  expect(screen.getByText('Add the caption if you can; place names are often there.')).toBeInTheDocument();
  expect(screen.queryByText(/We read TikTok captions automatically/)).not.toBeInTheDocument();
});

it('posts the pasted URL and optional caption, then reports the saved item', async () => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ status: 'success', sourceId: 'src_link' }),
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  const onSaved = jest.fn();
  render(<SaveLinkForm onSaved={onSaved} />);

  fireEvent.change(screen.getByLabelText('TikTok or Instagram link'), {
    target: { value: '  https://www.tiktok.com/t/ZPLaXhYUP/  ' },
  });
  fireEvent.change(screen.getByLabelText(/Caption/), {
    target: { value: 'Try the cafe in Lisbon' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save to Inbox' }));

  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledWith('/api/inbox/links', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ url: 'https://www.tiktok.com/t/ZPLaXhYUP/', caption: 'Try the cafe in Lisbon' }),
  }));
  global.fetch = originalFetch;
});
