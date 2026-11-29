import { logNewUserCreated } from '../auth-event-logging';

describe('new user logging', () => {
  it('does not log an email address', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      logNewUserCreated();
      expect(log).toHaveBeenCalledWith('New user created');
      expect(JSON.stringify(log.mock.calls)).not.toContain('@');
    } finally {
      log.mockRestore();
    }
  });
});
