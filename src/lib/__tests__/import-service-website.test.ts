/**
 * @jest-environment node
 *
 * The spreadsheet import is a write path for place websites, so it must apply
 * the same HTTP(S)-only rule as the place create/update routes.
 */
import { describe, it, expect } from '@jest/globals';
import { validateRows } from '../import-service';
import type { ColumnMapping } from '@/types/import';

const mappings: ColumnMapping[] = [
  { sourceColumn: 'Name', sourceIndex: 0, targetField: 'name', confidence: 1 },
  { sourceColumn: 'Website', sourceIndex: 1, targetField: 'website', confidence: 1 },
];

describe('import website validation', () => {
  it('accepts http and https websites', () => {
    const { valid, invalid } = validateRows(
      [
        ['Place A', 'https://example.com/a'],
        ['Place B', 'http://example.com/b'],
      ],
      mappings,
    );

    expect(invalid).toHaveLength(0);
    expect(valid).toHaveLength(2);
  });

  it('reads a schemeless host as https like the place editor does', () => {
    const { valid, invalid } = validateRows(
      [
        ['Place A', 'cafe.example'],
        ['Place B', 'www.cafe.com'],
      ],
      mappings,
    );

    expect(invalid).toHaveLength(0);
    expect(valid[0].mappedData.website).toBe('https://cafe.example/');
    expect(valid[1].mappedData.website).toBe('https://www.cafe.com/');
  });

  it('keeps a row whose website is only a placeholder', () => {
    const { valid, invalid } = validateRows(
      [['Place A', 'N/A']],
      mappings,
    );

    expect(invalid).toHaveLength(0);
    expect(valid).toHaveLength(1);
    expect(valid[0].mappedData.website ?? null).toBeNull();
  });

  it('rejects non-http website schemes rather than persisting them', () => {
    const { valid, invalid } = validateRows(
      [
        ['Place A', 'javascript:alert(1)'],
        ['Place B', 'ftp://example.com/file'],
      ],
      mappings,
    );

    expect(valid).toHaveLength(0);
    expect(invalid).toHaveLength(2);
    expect(invalid[0].errors.some((error) => error.field === 'website')).toBe(true);
    expect(invalid[1].errors.some((error) => error.field === 'website')).toBe(true);
  });
});
