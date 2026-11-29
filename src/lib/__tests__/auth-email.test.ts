import {
  getAuthBaseUrl,
  hashAuthToken,
  sendVerificationEmail,
  verificationTokenExpiresAt,
  verificationTokenIsValid,
} from '../auth-email';

describe('auth email delivery', () => {
  const env = process.env;

  beforeEach(() => {
    process.env = { ...env, NODE_ENV: 'test', AUTH_URL: 'http://localhost:3000' };
  });

  afterEach(() => {
    process.env = env;
    jest.restoreAllMocks();
  });

  it('uses only a trusted HTTPS origin in production', () => {
    process.env = { ...process.env, NODE_ENV: 'production' };
    delete process.env.AUTH_URL;
    expect(() => getAuthBaseUrl('https://tabidreams.com')).toThrow('AUTH_URL must be configured');
    process.env.AUTH_URL = 'http://attacker.example';
    expect(() => getAuthBaseUrl('https://tabidreams.com')).toThrow('valid AUTH_URL');
    process.env.AUTH_URL = 'https://tabidreams.com/some/path';
    expect(getAuthBaseUrl('https://attacker.example')).toBe('https://tabidreams.com');
  });

  it('requires Resend configuration in production without making a request', async () => {
    process.env = { ...process.env, NODE_ENV: 'production' };
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
    const fetchMock = jest.spyOn(global, 'fetch');

    await expect(sendVerificationEmail('person@example.com', null, 'https://tabidreams.com/verify'))
      .rejects.toThrow('not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends escaped email content through the Resend HTTP API', async () => {
    process.env.RESEND_API_KEY = 'resend-test-key';
    process.env.EMAIL_FROM = 'Tabi Dreams <hello@mail.tabidreams.com>';
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));

    await sendVerificationEmail('person@example.com', '<Traveler>', 'https://tabidreams.com/verify?token=x');

    expect(fetchMock).toHaveBeenCalledWith('https://api.resend.com/emails', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer resend-test-key' }),
    }));
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.to).toEqual(['person@example.com']);
    expect(body.html).toContain('Hi &lt;Traveler&gt;');
    expect(body.html).toContain('https://tabidreams.com/verify?token=x');
  });

  it('stores only a one-way token digest', () => {
    expect(hashAuthToken('secret')).toMatch(/^[a-f0-9]{64}$/);
    expect(hashAuthToken('secret')).not.toBe('secret');
  });

  it('sets a 24-hour expiration and rejects expired verification tokens', () => {
    const now = Date.UTC(2026, 0, 1);
    const expiresAt = verificationTokenExpiresAt(now);
    expect(expiresAt.getTime() - now).toBe(24 * 60 * 60 * 1000);
    expect(verificationTokenIsValid(expiresAt, now)).toBe(true);
    expect(verificationTokenIsValid(expiresAt, expiresAt.getTime())).toBe(false);
  });
});
