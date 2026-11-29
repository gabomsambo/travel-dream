/**
 * @jest-environment node
 */

// ── Mock Google Generative AI SDK (BEFORE imports) ─────────────────────
// Store the mock fn in a closure the factory can capture
const mockGenerateContent = jest.fn();

jest.mock('@google/generative-ai', () => {
  // Access the variable via closure — works because jest.mock factory
  // is called at runtime (despite being hoisted), and mockGenerateContent
  // is defined as a var-like jest.fn() that IS initialized by then.
  return {
    GoogleGenerativeAI: jest.fn().mockImplementation(() => ({
      getGenerativeModel: jest.fn().mockReturnValue({
        generateContent: (...args: unknown[]) => mockGenerateContent(...args),
      }),
    })),
  };
});
jest.mock('@/lib/spend-guard', () => ({ reserveSpend: jest.fn().mockResolvedValue(undefined) }));

// Mock PLACE_KINDS used by normalizePlaces
jest.mock('@/types/database', () => ({
  PLACE_KINDS: [
    'city', 'neighborhood', 'landmark', 'museum', 'gallery', 'viewpoint',
    'park', 'beach', 'natural', 'stay', 'hostel', 'hotel', 'restaurant',
    'cafe', 'bar', 'club', 'market', 'shop', 'experience', 'tour',
    'thermal', 'festival', 'transit', 'tip',
  ],
}));

// ── Import AFTER mock setup ────────────────────────────────────────────
import { GeminiExtractionService } from '@/lib/mass-upload/gemini-extraction-service';

// ── Helpers ────────────────────────────────────────────────────────────
function createGeminiResponse(places: Record<string, unknown>[], imageContext: Record<string, unknown> | null = null) {
  return {
    response: {
      text: () => JSON.stringify({ places, imageContext }),
    },
  };
}

const validPlace = {
  name: 'Test Place',
  kind: 'restaurant',
  city: 'Tokyo',
  country: 'Japan',
  admin: null,
  description: 'A nice place',
  tags: ['food'],
  vibes: ['cozy'],
  confidence: 0.9,
  price_level: '$$',
  best_time: null,
  activities: null,
  cuisine: ['japanese'],
  amenities: null,
  practicalInfo: null,
  recommendedBy: null,
};

describe('GeminiExtractionService', () => {
  let service: GeminiExtractionService;
  const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47]); // PNG magic bytes
  const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff]); // JPEG magic bytes

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    service = new GeminiExtractionService({ apiKey: 'test-api-key' });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('bounds the place list instead of discarding an over-long response', async () => {
    mockGenerateContent.mockResolvedValue(
      createGeminiResponse(Array.from({ length: 26 }, (_, i) => ({ ...validPlace, name: `Place ${i}` }))),
    );

    const result = await service.extractFromImage(pngBuffer, 'test.png', 'user-a');
    expect(result.places).toHaveLength(25);
    expect(result.places[24].name).toBe('Place 24');
  });

  it('bounds a paid response well over the cap instead of failing the screenshot', async () => {
    mockGenerateContent.mockResolvedValue(
      createGeminiResponse(Array.from({ length: 101 }, (_, i) => ({ ...validPlace, name: `Place ${i}` }))),
    );

    const result = await service.extractFromImage(pngBuffer, 'test.png', 'user-a');
    expect(result.places).toHaveLength(25);
    expect(result.places[24].name).toBe('Place 24');
  });

  it('treats a missing, non-array, or non-object place payload as an empty extraction', async () => {
    mockGenerateContent
      .mockResolvedValueOnce({ response: { text: () => JSON.stringify({}) } })
      .mockResolvedValueOnce({ response: { text: () => JSON.stringify({ places: null }) } })
      .mockResolvedValueOnce({ response: { text: () => JSON.stringify([]) } })
      .mockResolvedValueOnce({ response: { text: () => JSON.stringify(null) } });

    const missing = await service.extractFromImage(pngBuffer, 'test.png', 'user-a');
    const nonArray = await service.extractFromImage(pngBuffer, 'test.png', 'user-a');
    const arrayRoot = await service.extractFromImage(pngBuffer, 'test.png', 'user-a');
    const nullRoot = await service.extractFromImage(pngBuffer, 'test.png', 'user-a');

    expect(missing.places).toEqual([]);
    expect(nonArray.places).toEqual([]);
    expect(arrayRoot.places).toEqual([]);
    expect(nullRoot.places).toEqual([]);
  });

  it('coerces a malformed paid response rather than failing the screenshot', async () => {
    mockGenerateContent.mockResolvedValue(
      createGeminiResponse(
        [{
          name: 'Bistro',
          kind: 'Restaurant',
          city: 'Paris',
          country: 'France',
          description: 'x'.repeat(1300),
          tags: Array.from({ length: 25 }, (_, i) => `tag-${i}`),
          confidence: 5,
          recommendedBy: 'y'.repeat(200),
          unexpected: 'ignored',
        }],
        { platform: 'instagram', textDensity: 'Medium' },
      ),
    );

    const result = await service.extractFromText('caption', 'tiktok', 'user-a');
    expect(result.places).toHaveLength(1);
    expect(result.places[0].kind).toBe('landmark');
    expect(result.places[0].description).toHaveLength(1200);
    expect(result.places[0].tags).toHaveLength(20);
    expect(result.places[0].confidence).toBe(1);
    expect(result.places[0].recommendedBy).toHaveLength(160);
    expect(result.imageContext?.textDensity).toBe('low');
  });

  it('keeps places when a paid response omits optional fields', async () => {
    mockGenerateContent.mockResolvedValue(
      createGeminiResponse([{ name: 'No Confidence', kind: 'cafe' }]),
    );

    const result = await service.extractFromImage(pngBuffer, 'test.png', 'user-a');
    expect(result.places).toHaveLength(1);
    expect(result.places[0].confidence).toBe(0.5);
  });

  it('reads a TikTok carousel slide with its caption and tagged place context', async () => {
    mockGenerateContent.mockResolvedValue(createGeminiResponse([]));
    await service.extractFromImage(pngBuffer, 'slide-1.jpg', 'user-a', 'Caption: Ajuda Botanical Garden; tagged place: Ajuda Garden');
    const request = mockGenerateContent.mock.calls[0][0] as { contents: Array<{ parts: Array<{ text?: string }> }> };
    expect(request.contents[0].parts[0].text).toContain('Ajuda Botanical Garden');
  });

  it('drops raw area kinds from saved text before the kind taxonomy coerces them', async () => {
    mockGenerateContent.mockResolvedValue(
      createGeminiResponse([
        { ...validPlace, name: 'Algarve', kind: 'region', city: null, country: null },
        { ...validPlace, name: 'Alfama', kind: 'district', city: 'Lisbon' },
        { ...validPlace, name: 'Portugal', kind: 'country', city: null, country: null },
        { ...validPlace, name: 'Manteigaria', kind: 'cafe', city: 'Lisbon' },
      ]),
    );

    const result = await service.extractFromText('weekend in Alfama', 'tiktok', 'user-a');

    expect(result.places.map((place) => place.name)).toEqual(['Manteigaria']);
  });

  it('keeps area kinds on the screenshot path', async () => {
    mockGenerateContent.mockResolvedValue(
      createGeminiResponse([{ ...validPlace, name: 'Lisbon', kind: 'city', city: 'Lisbon' }]),
    );

    const result = await service.extractFromImage(pngBuffer, 'test.png', 'user-a');

    expect(result.places[0]).toMatchObject({ name: 'Lisbon', kind: 'city' });
  });

  it('extracts only explicit place names from saved text context', async () => {
    mockGenerateContent.mockResolvedValue(createGeminiResponse([validPlace]));
    const result = await service.extractFromText(
      'Social link: https://www.tiktok.com/@creator/video/7694185850497666335\nPasted caption: Visit this place in Lisbon',
      'tiktok',
    );

    expect(result.places[0].name).toBe('Test Place');
    const request = mockGenerateContent.mock.calls[0][0] as { contents: Array<{ parts: Array<{ text: string }> }> };
    expect(request.contents[0].parts[0].text).toContain('Do not open or infer information from links');
    expect(request.contents[0].parts[0].text).toContain('Pasted caption: Visit this place in Lisbon');
  });

  it('clamps confidence outside 0-1 range', async () => {
    mockGenerateContent.mockResolvedValue(
      createGeminiResponse([
        { ...validPlace, confidence: 5.0 },
      ])
    );

    const result = await service.extractFromImage(pngBuffer, 'test.png');
    expect(result.places[0].confidence).toBe(1);
  });

  it('strips markdown code fences from response', async () => {
    const jsonStr = JSON.stringify({
      places: [validPlace],
      imageContext: null,
    });
    mockGenerateContent.mockResolvedValue({
      response: { text: () => '```json\n' + jsonStr + '\n```' },
    });

    const result = await service.extractFromImage(jpegBuffer, 'test.jpg');
    expect(result.places).toHaveLength(1);
    expect(result.places[0].name).toBe('Test Place');
  });

  it('retries on 429 status error', async () => {
    const retryError = new Error('429 Too Many Requests');
    (retryError as unknown as Record<string, unknown>).status = 429;

    mockGenerateContent
      .mockRejectedValueOnce(retryError)
      .mockResolvedValueOnce(createGeminiResponse([validPlace]));

    const promise = service.extractFromImage(pngBuffer, 'test.png');
    await jest.advanceTimersByTimeAsync(2000); // advance past 1s backoff
    const result = await promise;
    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(result.places).toHaveLength(1);
  });

  it('does NOT retry on 400 errors', async () => {
    const nonRetryError = new Error('400 Bad Request');
    (nonRetryError as unknown as Record<string, unknown>).status = 400;

    mockGenerateContent.mockRejectedValue(nonRetryError);

    await expect(service.extractFromImage(pngBuffer, 'test.png')).rejects.toThrow('400 Bad Request');
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
  });

  it('throws after MAX_RETRIES exhausted', async () => {
    jest.useRealTimers(); // Use real timers for this test — backoff sleeps are short with mocked rejections

    const retryError = new Error('503 Service Unavailable');
    (retryError as unknown as Record<string, unknown>).status = 503;

    mockGenerateContent.mockRejectedValue(retryError);

    await expect(service.extractFromImage(pngBuffer, 'test.png')).rejects.toThrow('503 Service Unavailable');
    // MAX_RETRIES = 3, so it should try 3 times total
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
  }, 15000);
});
