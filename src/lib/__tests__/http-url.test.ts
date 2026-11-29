import { httpUrlSchema } from '../http-url';

describe('httpUrlSchema', () => {
  it.each(['http://example.com/a', 'https://example.com/a'])('accepts %s', (url) => {
    expect(httpUrlSchema.safeParse(url).success).toBe(true);
  });

  it.each(['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com', 'not a URL'])('rejects %s', (url) => {
    expect(httpUrlSchema.safeParse(url).success).toBe(false);
  });

  it('rejects URLs longer than the input cap', () => {
    expect(httpUrlSchema.safeParse(`https://example.com/${'a'.repeat(2048)}`).success).toBe(false);
  });
});
