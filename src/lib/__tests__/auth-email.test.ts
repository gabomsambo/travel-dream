import {
  buildVerificationUrl,
  getAuthBaseUrl,
  isVerificationEmailConfigured,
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

  it('stores only the SHA-256 digest of a token', () => {
    expect(hashAuthToken('secret')).toBe('2bb80d537b1da3e38bd30361aa855686bde0eacd7162fef6a25fe97bf527a25b');
  });

  it('puts the email and token in the link fragment, never the query', () => {
    const link = new URL(buildVerificationUrl('https://tabidreams.com', 'a+b@example.com', 'tok_123'));
    expect(link.origin + link.pathname).toBe('https://tabidreams.com/verify-email');
    expect(link.search).toBe('');
    const fragment = new URLSearchParams(link.hash.slice(1));
    expect(fragment.get('email')).toBe('a+b@example.com');
    expect(fragment.get('token')).toBe('tok_123');
  });

  it('reports sign-up unavailable in production until Resend and AUTH_URL are configured', () => {
    process.env = { ...process.env, NODE_ENV: 'production', AUTH_URL: 'https://tabidreams.com' };
    delete process.env.RESEND_API_KEY;
    process.env.EMAIL_FROM = 'Tabi Dreams <hello@mail.tabidreams.com>';
    expect(isVerificationEmailConfigured()).toBe(false);

    process.env.RESEND_API_KEY = 'resend-test-key';
    expect(isVerificationEmailConfigured()).toBe(true);

    process.env.AUTH_URL = 'http://tabidreams.com';
    expect(isVerificationEmailConfigured()).toBe(false);

    process.env = { ...process.env, NODE_ENV: 'test' };
    delete process.env.RESEND_API_KEY;
    expect(isVerificationEmailConfigured()).toBe(true);
  });

  it('sets a 24-hour expiration and rejects expired verification tokens', () => {
    const now = Date.UTC(2026, 0, 1);
    const expiresAt = verificationTokenExpiresAt(now);
    expect(expiresAt.getTime() - now).toBe(24 * 60 * 60 * 1000);
    expect(verificationTokenIsValid(expiresAt, now)).toBe(true);
    expect(verificationTokenIsValid(expiresAt, expiresAt.getTime())).toBe(false);
  });
});
