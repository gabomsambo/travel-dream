import { PlaceHoursSchema, DayBucketSchema } from '@/types/database';

describe('bounded place payload schemas', () => {
  it('accepts ordinary hours', () => {
    expect(PlaceHoursSchema.safeParse({ monday: 'h'.repeat(600) }).success).toBe(true);
  });

  it('rejects over-long hours keys and too many entries', () => {
    expect(PlaceHoursSchema.safeParse({ ['k'.repeat(101)]: '9-5' }).success).toBe(false);
    const many = Object.fromEntries(
      Array.from({ length: 101 }, (_, i) => [`day${i}`, '9-5']),
    );
    expect(PlaceHoursSchema.safeParse(many).success).toBe(false);
  });

  it('rejects over-long day-bucket ids and string lists', () => {
    const bucket = (over: Record<string, unknown>) => ({
      id: 'bucket-1',
      dayNumber: 1,
      placeIds: ['place-1'],
      ...over,
    });

    expect(DayBucketSchema.safeParse(bucket({})).success).toBe(true);
    expect(DayBucketSchema.safeParse(bucket({ id: 'i'.repeat(201) })).success).toBe(false);
    expect(DayBucketSchema.safeParse(bucket({ placeIds: ['p'.repeat(201)] })).success).toBe(false);
    expect(
      DayBucketSchema.safeParse(
        bucket({ lockedPlaceIds: Array.from({ length: 501 }, () => 'place-1') }),
      ).success,
    ).toBe(false);
  });
});
