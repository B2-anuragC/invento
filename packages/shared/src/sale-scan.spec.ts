import { describe, expect, it } from 'vitest';

import { confidenceBand, linesTotalMismatch, scanLineTotal } from './sale-scan.js';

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
