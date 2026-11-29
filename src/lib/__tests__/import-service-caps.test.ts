/**
 * @jest-environment node
 *
 * Imported rows are later re-saved through the place update route, so import
 * must apply the same field limits or an imported row cannot be echoed back.
 */
import { describe, it, expect } from '@jest/globals';
import { validateRows } from '../import-service';
import type { ColumnMapping } from '@/types/import';

const mappings: ColumnMapping[] = [
  { sourceColumn: 'Name', sourceIndex: 0, targetField: 'name', confidence: 1 },
  { sourceColumn: 'Tags', sourceIndex: 1, targetField: 'tags', confidence: 1 },
  { sourceColumn: 'Hours', sourceIndex: 2, targetField: 'hours', confidence: 1 },
  { sourceColumn: 'Last Visited', sourceIndex: 3, targetField: 'lastVisited', confidence: 1 },
];

function row(name: string, tags: string, hours: string, lastVisited: string): string[] {
  return [name, tags, hours, lastVisited];
}

describe('import place field caps', () => {
  it('accepts values at the place update echo limits', () => {
    const { valid, invalid } = validateRows(
      [
        row(
          'Place',
          't'.repeat(2048),
          JSON.stringify({ monday: 'h'.repeat(2048) }),
          'x'.repeat(500),
        ),
      ],
      mappings,
    );

    expect(invalid).toHaveLength(0);
    expect(valid).toHaveLength(1);
  });

  it('rejects a tag item over the place update item cap', () => {
    const { valid, invalid } = validateRows(
      [row('Place', 't'.repeat(2049), '', '')],
      mappings,
    );

    expect(valid).toHaveLength(0);
    expect(invalid[0].errors.some((error) => error.field.startsWith('tags'))).toBe(true);
  });

  it('rejects more tag items than the place update array cap', () => {
    const tags = Array.from({ length: 2049 }, () => 'a').join(';');
    const { valid, invalid } = validateRows(
      [row('Place', tags, '', '')],
      mappings,
    );

    expect(valid).toHaveLength(0);
    expect(invalid[0].errors.some((error) => error.field.startsWith('tags'))).toBe(true);
  });

  it('rejects an hours value over the place hours cap', () => {
    const { valid, invalid } = validateRows(
      [row('Place', '', JSON.stringify({ monday: 'h'.repeat(2049) }), '')],
      mappings,
    );

    expect(valid).toHaveLength(0);
    expect(invalid[0].errors.some((error) => error.field.startsWith('hours'))).toBe(true);
  });

  it('rejects a visited date over the place update cap', () => {
    const { valid, invalid } = validateRows(
      [row('Place', '', '', 'x'.repeat(501))],
      mappings,
    );

    expect(valid).toHaveLength(0);
    expect(invalid[0].errors.some((error) => error.field === 'lastVisited')).toBe(true);
  });
});
