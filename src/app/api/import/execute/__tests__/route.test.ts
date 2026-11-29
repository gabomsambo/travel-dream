jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn().mockResolvedValue({ id: 'user-1' }),
  isAuthError: jest.fn().mockReturnValue(false),
}));
jest.mock('@/lib/import-service', () => ({
  validateRows: jest.fn().mockReturnValue({ valid: [], invalid: [] }),
  preparePlacesForImport: jest.fn().mockReturnValue([]),
}));
jest.mock('@/lib/db-mutations', () => ({
  batchCreatePlaces: jest.fn(),
}));
jest.mock('@/lib/db-utils', () => ({
  NotFoundError: class NotFoundError extends Error {},
}));

import { NextRequest } from 'next/server';
import { batchCreatePlaces } from '@/lib/db-mutations';
import { validateRows, preparePlacesForImport } from '@/lib/import-service';
import { POST } from '../route';

function request(body: unknown): NextRequest {
  return new Request('http://localhost/api/import/execute', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as NextRequest;
}

const validBody = {
  rows: [['value']],
  mappings: [{ sourceColumn: 'Name', sourceIndex: 0, targetField: 'name', confidence: 1 }],
  options: { confidentMode: true, targetStatus: 'library', template: 'auto' },
};

describe('POST /api/import/execute input and error handling', () => {
  it('rejects cell strings over the website cap before executing the import', async () => {
    const response = await POST(request({ ...validBody, rows: [['x'.repeat(8193)]] }));

    expect(response.status).toBe(400);
    expect(batchCreatePlaces).not.toHaveBeenCalled();
  });

  it('accepts a website-sized cell up to the website cap', async () => {
    (validateRows as jest.Mock).mockReturnValueOnce({ valid: [{}], invalid: [] });
    (preparePlacesForImport as jest.Mock).mockReturnValueOnce([
      { data: {}, rowNumber: 2, toLibrary: false },
    ]);
    (batchCreatePlaces as jest.Mock).mockResolvedValueOnce({
      success: [{ id: 'plc_1' }],
      failed: [],
    });

    const website = 'https://example.com/' + 'a'.repeat(2049 - 'https://example.com/'.length);
    const response = await POST(request({ ...validBody, rows: [[website]] }));

    expect(response.status).toBe(200);
    expect(validateRows).toHaveBeenCalledWith([[website]], expect.anything());
  });

  it('returns a generic error when import persistence fails', async () => {
    (validateRows as jest.Mock).mockReturnValueOnce({ valid: [{}], invalid: [] });
    (batchCreatePlaces as jest.Mock).mockRejectedValueOnce(new Error('SQLITE_ERROR: SELECT secrets'));
    const response = await POST(request(validBody));

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject({ message: 'Request failed' });
    expect(JSON.stringify(body)).not.toContain('SQLITE_ERROR');
  });

  it('does not return driver errors for individual failed rows', async () => {
    (validateRows as jest.Mock).mockReturnValueOnce({ valid: [{}], invalid: [] });
    (preparePlacesForImport as jest.Mock).mockReturnValueOnce([
      { data: {}, rowNumber: 2, toLibrary: false },
    ]);
    (batchCreatePlaces as jest.Mock).mockResolvedValueOnce({
      success: [],
      failed: [{ index: 0, error: 'SQLITE_CONSTRAINT: UNIQUE constraint failed: places.id' }],
    });

    const response = await POST(request(validBody));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(JSON.stringify(body)).not.toContain('SQLITE_CONSTRAINT');
    expect(body.result.errors).toEqual([{ row: 2, error: 'Could not import this row' }]);
  });
});
