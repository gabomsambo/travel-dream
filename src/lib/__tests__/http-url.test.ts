import { httpUrlSchema, importWebsiteUrlSchema, websiteUrlSchema } from '../http-url';

describe('httpUrlSchema', () => {
  it.each(['http://example.com/a', 'https://example.com/a'])('accepts %s', (url) => {
    expect(httpUrlSchema.safeParse(url).success).toBe(true);
  });

  it('reads a schemeless host as https', () => {
    expect(httpUrlSchema.parse('cafe.example')).toBe('https://cafe.example/');
  });

  it('keeps a dotted host with a port instead of reading it as a scheme', () => {
    expect(httpUrlSchema.parse('cafe.example:8080/menu')).toBe('https://cafe.example:8080/menu');
  });

  it.each(['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com', 'not a URL'])('rejects %s', (url) => {
    expect(httpUrlSchema.safeParse(url).success).toBe(false);
  });

  it.each(['N/A', 'none', '-', 'localhost'])('does not turn %s into a URL', (value) => {
    expect(httpUrlSchema.safeParse(value).success).toBe(false);
    expect(websiteUrlSchema.parse(value)).toBeNull();
  });

  it('rejects URLs longer than the input cap', () => {
    expect(httpUrlSchema.safeParse(`https://example.com/${'a'.repeat(2048)}`).success).toBe(false);
  });

  it('rejects a URL whose normalized href exceeds the input cap', () => {
    expect(httpUrlSchema.safeParse(`https://example.com/${'a '.repeat(1000)}`).success).toBe(false);
  });
});

describe('websiteUrlSchema', () => {
  it('keeps a valid http(s) website longer than the input cap', () => {
    const long = `https://example.com/${'a'.repeat(3000)}`;
    expect(websiteUrlSchema.parse(long)).toBe(long);
  });

  it('rejects a website over the storage cap instead of nulling it', () => {
    const tooLong = `https://example.com/${'a'.repeat(8192)}`;
    expect(websiteUrlSchema.safeParse(tooLong).success).toBe(false);
  });

  it('rejects raw input over the cap before normalization', () => {
    expect(websiteUrlSchema.safeParse('a'.repeat(9000)).success).toBe(false);
    expect(websiteUrlSchema.safeParse(`javascript:alert(1)${' '.repeat(9000)}`).success).toBe(false);
    expect(websiteUrlSchema.safeParse(`ftp://example.com/${' '.repeat(9000)}`).success).toBe(false);
    expect(websiteUrlSchema.safeParse('https://example.com/'.padEnd(9000, ' ')).success).toBe(false);
  });

  it('rejects a website whose normalized href exceeds the cap', () => {
    expect(websiteUrlSchema.safeParse(`https://example.com/${'a '.repeat(4000)}`).success).toBe(false);
  });

  it('canonicalizes a bare host and nulls a non-http scheme', () => {
    expect(websiteUrlSchema.parse('cafe.example')).toBe('https://cafe.example/');
    expect(websiteUrlSchema.parse('javascript:alert(1)')).toBeNull();
  });

  it('trims surrounding whitespace from a valid URL under the cap', () => {
    expect(websiteUrlSchema.parse('  https://example.com/  ')).toBe('https://example.com/');
  });
});

describe('importWebsiteUrlSchema', () => {
  it('reads a bare host as https', () => {
    expect(importWebsiteUrlSchema.parse('cafe.example')).toBe('https://cafe.example/');
  });

  it('nulls a placeholder instead of failing the row', () => {
    expect(importWebsiteUrlSchema.parse('N/A')).toBeNull();
    expect(importWebsiteUrlSchema.parse('-')).toBeNull();
  });

  it('rejects an explicit non-http scheme', () => {
    expect(importWebsiteUrlSchema.safeParse('javascript:alert(1)').success).toBe(false);
    expect(importWebsiteUrlSchema.safeParse('ftp://example.com/file').success).toBe(false);
  });

  it('rejects a website whose normalized href exceeds the cap', () => {
    expect(importWebsiteUrlSchema.safeParse(`https://example.com/${'a '.repeat(4000)}`).success).toBe(false);
  });
});
