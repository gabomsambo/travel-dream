/** @jest-environment node */

jest.mock('@/lib/blob-orphan-sweep', () => ({
  sweepUnregisteredUserUploads: jest.fn(),
}));

import { GET } from '@/app/api/cron/blob-orphan-sweep/route';
import { sweepUnregisteredUserUploads } from '@/lib/blob-orphan-sweep';

const priorSecret = process.env.CRON_SECRET;

afterAll(() => {
  if (priorSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = priorSecret;
});

describe('GET /api/cron/blob-orphan-sweep', () => {
  beforeEach(() => {
    process.env.CRON_SECRET = 'cron-secret-for-test';
    jest.clearAllMocks();
    (sweepUnregisteredUserUploads as jest.Mock).mockResolvedValue({
      scanned: 5,
      eligible: 3,
      deleted: 2,
      referenced: 1,
      hasMore: false,
    });
  });

  it('rejects a request without the cron secret', async () => {
    const response = await GET(new Request('http://local.test/api/cron/blob-orphan-sweep') as never);
    expect(response.status).toBe(401);
    expect(sweepUnregisteredUserUploads).not.toHaveBeenCalled();
  });

  it('runs the bounded sweep only for the configured cron secret', async () => {
    const response = await GET(new Request('http://local.test/api/cron/blob-orphan-sweep', {
      headers: { authorization: 'Bearer cron-secret-for-test' },
    }) as never);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ deleted: 2, hasMore: false });
    expect(sweepUnregisteredUserUploads).toHaveBeenCalledTimes(1);
  });
});
