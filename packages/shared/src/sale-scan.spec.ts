import { describe, expect, it } from 'vitest';

import { confidenceBand, linesTotalMismatch, paddedRegion, regionPixels, scanLineTotal, validRegion } from './sale-scan.js';

describe('confidenceBand', () => {
  it('uses the thresholds from docs/AI.md', () => {
    expect(confidenceBand(0.99)).toBe('confident');
    expect(confidenceBand(0.95)).toBe('check');
    expect(confidenceBand(0.7)).toBe('check');
    expect(confidenceBand(0.69)).toBe('pick');
    expect(confidenceBand(0)).toBe('pick');
  });
});

describe('scanLineTotal', () => {
  it('multiplies quantity by rate in paise', () => {
    expect(scanLineTotal({ quantity: '20', rate: '45', amount: null })).toBe(90000);
    expect(scanLineTotal({ quantity: '1.5', rate: '33.33', amount: '1' })).toBe(5000);
  });
  it('falls back to the written amount', () => {
    expect(scanLineTotal({ quantity: null, rate: '45', amount: '900' })).toBe(90000);
    expect(scanLineTotal({ quantity: '2', rate: null, amount: null })).toBeNull();
  });
});

describe('linesTotalMismatch', () => {
  const lines = [{ quantity: '20', rate: '45', amount: '900' }, { quantity: '5', rate: '110', amount: '550' }];
  it('is quiet when the total matches within a rupee or is unknown', () => {
    expect(linesTotalMismatch(lines, '1450')).toBe('');
    expect(linesTotalMismatch(lines, '1450.80')).toBe('');
    expect(linesTotalMismatch(lines, null)).toBe('');
    expect(linesTotalMismatch([{ quantity: null, rate: null, amount: null }], '10')).toBe('');
  });
  it('warns with both amounts', () => {
    expect(linesTotalMismatch(lines, '1550')).toBe('The lines add up to ₹1,450.00, but the bill says ₹1,550.00. Check for a missed or misread line.');
  });
});

describe('the part of a photo to read', () => {
  it('accepts a usable box and refuses the rest', () => {
    expect(validRegion({ x: 0.1, y: 0.2, width: 0.5, height: 0.3 })).toEqual({ x: 0.1, y: 0.2, width: 0.5, height: 0.3 });
    expect(validRegion({ x: 0.8, y: 0.2, width: 0.5, height: 0.3 })?.width).toBeCloseTo(0.2);
    expect(validRegion({ x: 0.1, y: 0.2, width: 0.01, height: 0.3 })).toBeNull();
    expect(validRegion({ x: '0', y: 0, width: 1, height: 1 })).toBeNull();
    expect(validRegion(null)).toBeNull();
  });
  it('adds room around a found bill without leaving the photo', () => {
    const padded = paddedRegion({ x: 0.01, y: 0.5, width: 0.98, height: 0.2 });
    expect(padded.x).toBe(0);
    expect(padded.x + padded.width).toBe(1);
    expect(padded.y).toBeCloseTo(0.475);
    expect(padded.height).toBeCloseTo(0.25);
  });
  it('gives whole pixels inside the photo', () => {
    expect(regionPixels({ x: 0.1, y: 0.5, width: 0.8, height: 0.5 }, { width: 1001, height: 601 })).toEqual({ left: 100, top: 301, width: 801, height: 300 });
  });
});
