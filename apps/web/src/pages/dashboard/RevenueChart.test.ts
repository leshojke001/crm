import { describe, expect, it } from 'vitest';
import { niceScale } from './RevenueChart';

describe('niceScale', () => {
  it('rounds the axis up to 1, 2 or 5 × 10^n steps', () => {
    expect(niceScale(450)).toEqual({ max: 600, step: 200 });
    expect(niceScale(1000)).toEqual({ max: 1000, step: 500 });
    expect(niceScale(97_300)).toEqual({ max: 100_000, step: 50_000 });
    expect(niceScale(3)).toEqual({ max: 3, step: 1 });
    expect(niceScale(0)).toEqual({ max: 1, step: 1 });
  });
});
