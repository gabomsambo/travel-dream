import { extractionContext } from '@/lib/link-import/extraction-context';
import { parseSocialLink } from '@/lib/link-import/url';

it('feeds captions and structured TikTok place tags to the existing text extraction', () => {
  const parsed = parseSocialLink('https://www.tiktok.com/@creator/video/7694185850497666335');
  if (!parsed.supported) throw new Error('Invalid fixture link');

  const context = extractionContext(parsed.link, 'Try the custard tarts here #lisbon', {
    authorHandle: 'creator',
    hashtags: ['lisbon'],
    placeName: 'Manteigaria',
    placeAddress: 'Rua do Loreto 2',
    placeCategory: 'Bakery',
    placeCity: 'Lisbon',
    placeSourceId: 'poi-42',
  });
  for (const line of [
    'Place mentioned in link: Manteigaria',
    'Tagged place address: Rua do Loreto 2',
    'Tagged place category: Bakery',
    'Tagged place city: Lisbon',
    'Tagged place source id: poi-42',
    'Hashtags: #lisbon',
    'Pasted caption:\nTry the custard tarts here #lisbon',
  ]) expect(context).toContain(line);
});

it('keeps the page caption and the pasted caption apart', () => {
  const parsed = parseSocialLink('https://www.tiktok.com/@creator/video/7694185850497666335');
  if (!parsed.supported) throw new Error('Invalid fixture link');

  const context = extractionContext(parsed.link, 'best tarts', {
    caption: 'The custard tarts at Manteigaria in Lisbon #lisbon',
  });

  expect(context).toContain('Post caption:\nThe custard tarts at Manteigaria in Lisbon #lisbon');
  expect(context).toContain('Pasted caption:\nbest tarts');
});

it('removes hashtag-only country mentions before place extraction', () => {
  const parsed = parseSocialLink('https://www.tiktok.com/@creator/video/7694185850497666335');
  if (!parsed.supported) throw new Error('Invalid fixture link');
  const context = extractionContext(parsed.link, undefined, {
    caption: 'Cancun hotel deal #mexico',
    hashtags: ['mexico', 'cancun'],
  });
  expect(context).toContain('Post caption:\nCancun hotel deal');
  expect(context).toContain('Hashtags: #cancun');
  expect(context).not.toContain('mexico');
});

it('keeps a place hashtag that is not a country', () => {
  const parsed = parseSocialLink('https://www.tiktok.com/@creator/video/7694185850497666335');
  if (!parsed.supported) throw new Error('Invalid fixture link');
  const context = extractionContext(parsed.link, 'sunset #jeronimomonastery', undefined);
  expect(context).toContain('Pasted caption:\nsunset #jeronimomonastery');
});

it('does not repeat a caption that is both the page caption and the pasted one', () => {
  const parsed = parseSocialLink('https://www.tiktok.com/@creator/video/7694185850497666335');
  if (!parsed.supported) throw new Error('Invalid fixture link');

  const context = extractionContext(parsed.link, 'The custard tarts at Manteigaria', {
    caption: 'The custard tarts at Manteigaria',
  });

  expect(context).not.toContain('Post caption:');
  expect(context.match(/The custard tarts at Manteigaria/g)).toHaveLength(1);
});
