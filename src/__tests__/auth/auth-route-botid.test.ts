/** @jest-environment node */
jest.mock('botid/server', () => ({
  checkBotId: jest.fn(),
}));
jest.mock('@/lib/auth', () => ({
  handlers: { POST: jest.fn().mockResolvedValue(new Response('ok', { status: 200 })) },
}));

import { checkBotId } from 'botid/server';
import { handlers } from '@/lib/auth';
import { POST } from '@/app/api/auth/[...nextauth]/route';

describe('NextAuth BotID checks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('blocks bot-marked credential callback requests before NextAuth runs', async () => {
    (checkBotId as jest.Mock).mockResolvedValue({ isBot: true });
    const request = {
      nextUrl: { pathname: '/api/auth/callback/credentials' },
    } as never;

    const response = await POST(request);
    expect(response.status).toBe(403);
    expect(handlers.POST).not.toHaveBeenCalled();
  });

  it('checks signin posts with Basic mode and lets valid sessions continue', async () => {
    (checkBotId as jest.Mock).mockResolvedValue({ isBot: false });
    const request = {
      nextUrl: { pathname: '/api/auth/signin/google' },
      url: 'https://tabidreams.com/api/auth/signin/google',
    } as never;

    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(checkBotId).toHaveBeenCalledWith({ advancedOptions: { checkLevel: 'basic' } });
    expect(handlers.POST).toHaveBeenCalledWith(request);
  });

  it('continues to NextAuth when the bot check itself is unavailable', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    (checkBotId as jest.Mock).mockRejectedValueOnce(new Error('the x-vercel-oidc-token header is missing'));
    const request = {
      nextUrl: { pathname: '/api/auth/callback/credentials' },
      url: 'https://tabidreams.com/api/auth/callback/credentials',
    } as never;

    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(handlers.POST).toHaveBeenCalledWith(request);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
