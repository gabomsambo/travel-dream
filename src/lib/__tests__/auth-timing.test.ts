import { AUTH_RESPONSE_FLOOR_MS, waitForResponseFloor } from '../auth-timing';

describe('auth response floor', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('holds a fast response until the floor has passed since the request started', async () => {
    const startedAt = Date.now();
    jest.advanceTimersByTime(100);
    let settled = false;
    const waiting = waitForResponseFloor(startedAt).then(() => { settled = true; });

    await jest.advanceTimersByTimeAsync(AUTH_RESPONSE_FLOOR_MS - 101);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await waiting;
    expect(settled).toBe(true);
  });

  it('does not delay a response that already took longer than the floor', async () => {
    const startedAt = Date.now() - AUTH_RESPONSE_FLOOR_MS - 1;
    const timeout = jest.spyOn(global, 'setTimeout');
    await waitForResponseFloor(startedAt);
    expect(timeout).not.toHaveBeenCalled();
  });
});
