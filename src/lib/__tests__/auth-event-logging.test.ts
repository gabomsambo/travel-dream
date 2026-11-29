import { authEvents } from '../auth-event-logging';

describe('new user logging', () => {
  it('does not log the new user email', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      await authEvents.createUser({ user: { email: 'person@example.com' } });

      expect(log).toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain('person@example.com');
    } finally {
      log.mockRestore();
    }
  });
});
