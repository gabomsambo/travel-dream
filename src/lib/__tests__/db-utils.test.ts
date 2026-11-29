jest.mock('@/db', () => ({ db: {} }));

import { withErrorHandling } from '../db-utils';

describe('withErrorHandling', () => {
  it('keeps SQL details out of the client-visible error while retaining the cause for server logs', async () => {
    const failure = new Error('SQLITE_ERROR: SELECT * FROM private_table');
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      await expect(withErrorHandling(async () => { throw failure; }, 'test query'))
        .rejects.toMatchObject({ message: 'Database operation failed in test query', cause: failure });
      expect(log).toHaveBeenCalledWith('Database error in test query:', failure);
    } finally {
      log.mockRestore();
    }
  });
});
