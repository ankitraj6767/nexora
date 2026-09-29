import { describe, expect, it } from 'vitest';
import { barHeight, seriesPeak, sumByDate } from './series';

describe('sumByDate', () => {
  it('sums several series by day, oldest first', () => {
    expect(
      sumByDate([
        [
          { date: '2026-03-02', value: 2 },
          { date: '2026-03-01', value: 1 },
        ],
        [
          { date: '2026-03-01', value: 4 },
          { date: '2026-03-03', value: 5 },
        ],
      ]),
    ).toEqual([
      { date: '2026-03-01', value: 5 },
      { date: '2026-03-02', value: 2 },
      { date: '2026-03-03', value: 5 },
    ]);
  });

  it('orders across month and year boundaries by the UTC date string', () => {
    const dates = sumByDate([
      [
        { date: '2027-01-01', value: 1 },
        { date: '2026-12-31', value: 1 },
        { date: '2026-02-28', value: 1 },
      ],
    ]).map((point) => point.date);
    expect(dates).toEqual(['2026-02-28', '2026-12-31', '2027-01-01']);
  });

  it('keeps a day no series reported absent rather than inventing a zero', () => {
    const summed = sumByDate([
      [{ date: '2026-03-01', value: 1 }],
      [{ date: '2026-03-03', value: 1 }],
    ]);
    expect(summed.map((point) => point.date)).toEqual(['2026-03-01', '2026-03-03']);
  });

  it('keeps a reported zero day', () => {
    expect(sumByDate([[{ date: '2026-03-01', value: 0 }]])).toEqual([
      { date: '2026-03-01', value: 0 },
    ]);
  });

  it('treats a non-finite value as nothing for that series', () => {
    expect(
      sumByDate([[{ date: '2026-03-01', value: Number.NaN }], [{ date: '2026-03-01', value: 3 }]]),
    ).toEqual([{ date: '2026-03-01', value: 3 }]);
  });

  it('is empty for no series and for empty series', () => {
    expect(sumByDate([])).toEqual([]);
    expect(sumByDate([[], []])).toEqual([]);
  });
});

describe('seriesPeak', () => {
  it('is the largest value, and 0 for an empty or all-negative series', () => {
    expect(
      seriesPeak([
        { date: '2026-03-01', value: 3 },
        { date: '2026-03-02', value: 9 },
      ]),
    ).toBe(9);
    expect(seriesPeak([])).toBe(0);
    expect(seriesPeak([{ date: '2026-03-01', value: -2 }])).toBe(0);
  });
});

describe('barHeight', () => {
  it('scales linearly to the peak', () => {
    expect(barHeight(10, 10, 116)).toBe(116);
    expect(barHeight(5, 10, 116)).toBe(58);
  });

  it('draws at least a sliver, including for zero and negative values', () => {
    expect(barHeight(0, 10, 116)).toBe(1);
    expect(barHeight(-3, 10, 116)).toBe(1);
    expect(barHeight(0.01, 10, 116)).toBe(1);
  });

  it('draws a flat series at 1 instead of dividing by zero', () => {
    expect(barHeight(0, 0, 116)).toBe(1);
  });
});
