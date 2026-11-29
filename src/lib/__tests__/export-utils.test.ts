import { escapeCSV } from '../export-utils';

describe('escapeCSV', () => {
  it.each(['=', '+', '-', '@', '\t', '\r'])('neutralizes cells beginning with %j', (prefix) => {
    const neutralized = `'${prefix}1+1`;
    expect(escapeCSV(`${prefix}1+1`)).toBe(
      prefix === '\r' ? `"${neutralized}"` : neutralized,
    );
  });

  it('quotes cells containing carriage returns and doubles embedded quotes', () => {
    expect(escapeCSV('first\rsecond,"third"')).toBe('"first\rsecond,""third"""');
  });

  it('leaves ordinary cells unchanged', () => {
    expect(escapeCSV('Lisbon')).toBe('Lisbon');
  });
});
