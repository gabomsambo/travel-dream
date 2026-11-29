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

  it('leaves numeric cells unchanged so negative coordinates stay numeric', () => {
    expect(escapeCSV('-9.139')).toBe('-9.139');
    expect(escapeCSV('-42')).toBe('-42');
  });

  it('still prefixes text that only starts like a number', () => {
    expect(escapeCSV('-1+cmd')).toBe("'-1+cmd");
  });
});
