jest.mock('next-auth/providers/google', () => ({
  __esModule: true,
  default: jest.fn((options: Record<string, unknown>) => ({ id: 'google', ...options })),
}));

import { authConfig } from '../auth.config';

describe('authentication security configuration', () => {
  it('uses seven-day JWT sessions with a one-day refresh cadence', () => {
    expect(authConfig.session).toMatchObject({
      strategy: 'jwt',
      maxAge: 7 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
    });
  });

  it('does not enable dangerous Google email account linking', () => {
    expect(authConfig.providers[0]).not.toHaveProperty('allowDangerousEmailAccountLinking', true);
  });
});
