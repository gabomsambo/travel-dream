/**
 * @jest-environment node
 */
process.env.BETA_TESTER_IDS = 'usr_beta';

import { getRouteTier } from '@/lib/rate-limit';

describe('getRouteTier', () => {
  it('gives photo resolves their own tier, for beta testers too', () => {
    expect(getRouteTier('/api/photos/resolve/att_1', 'usr_regular')).toBe('photo-resolve');
    expect(getRouteTier('/api/photos/resolve/att_1', 'usr_beta')).toBe('photo-resolve');
  });

  it('gives the private photo route the same per-image tier', () => {
    expect(getRouteTier('/api/photos/private', 'usr_regular')).toBe('photo-resolve');
    expect(getRouteTier('/api/photos/private', 'usr_beta')).toBe('photo-resolve');
  });

  it('keeps paid route tiers for beta testers while leaving the default tier relaxed', () => {
    expect(getRouteTier('/api/upload/sessions', 'usr_regular')).toBe('standard');
    expect(getRouteTier('/api/upload/sessions', 'usr_beta')).toBe('standard');
    expect(getRouteTier('/api/photos/search', 'usr_regular')).toBe('photo-search');
    expect(getRouteTier('/api/photos/search', 'usr_beta')).toBe('photo-search');
    expect(getRouteTier('/api/inbox/links', 'usr_regular')).toBe('standard');
    expect(getRouteTier('/api/inbox/links', 'usr_beta')).toBe('standard');
    expect(getRouteTier('/api/share/links', 'usr_beta')).toBe('share-link');
    expect(getRouteTier('/api/places', 'usr_regular')).toBe('relaxed');
    expect(getRouteTier('/api/places', 'usr_beta')).toBe('relaxed');
    expect(getRouteTier('/api/auth/register')).toBe('auth');
  });
});
