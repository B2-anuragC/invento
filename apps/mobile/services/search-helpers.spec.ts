import { describe, expect, it } from 'vitest';
import { acceptDecimalInput, capResults, matchesContactSearch, moreResultsHint, normalizePhone, rankMap } from './search-helpers';

describe('normalizePhone', () => {
  it('drops spaces, symbols and the +91 or 0 prefix', () => {
    expect(normalizePhone('98765 43210')).toBe('9876543210');
    expect(normalizePhone('+91 98765-43210')).toBe('9876543210');
    expect(normalizePhone('098765 43210')).toBe('9876543210');
    expect(normalizePhone('(022) 2345 6789')).toBe('2223456789');
    expect(normalizePhone(null)).toBe('');
  });
});

describe('matchesContactSearch', () => {
  it('finds a stored number however it is typed', () => {
    expect(matchesContactSearch('98765 43210', 'Ravi', '9876543210')).toBe(true);
    expect(matchesContactSearch('+91 98765', 'Ravi', '9876543210')).toBe(true);
    expect(matchesContactSearch('9876543210', 'Ravi', '+91 98765 43210')).toBe(true);
    expect(matchesContactSearch('43210', 'Ravi', '98765-43210')).toBe(true);
  });
  it('still matches names and does not treat words as numbers', () => {
    expect(matchesContactSearch('ravi', 'Ravi Kumar', null)).toBe(true);
    expect(matchesContactSearch('', 'Anyone', null)).toBe(true);
    expect(matchesContactSearch('sharma', 'Ravi', '9876543210')).toBe(false);
    expect(matchesContactSearch('12', 'Ravi', '9876543210')).toBe(false);
    expect(matchesContactSearch('11111', 'Ravi', '9876543210')).toBe(false);
  });
});

describe('rankMap and capResults', () => {
  it('ranks ids by first position', () => {
    const ranks = rankMap(['b', 'a', 'b']);
    expect(ranks.get('b')).toBe(0);
    expect(ranks.get('a')).toBe(1);
    expect(ranks.has('c')).toBe(false);
  });
  it('caps long lists and reports what was left out', () => {
    expect(capResults([1, 2, 3], 2)).toEqual({ shown: [1, 2], hidden: 1 });
    expect(capResults([1], 2)).toEqual({ shown: [1], hidden: 0 });
    expect(moreResultsHint(1)).toBe('1 more match. Type more to narrow the list.');
    expect(moreResultsHint(5)).toContain('5 more matches');
  });
});

describe('acceptDecimalInput', () => {
  it('accepts plain decimals with up to the allowed places', () => {
    expect(acceptDecimalInput('1.5')).toBe('1.5');
    expect(acceptDecimalInput('.25')).toBe('.25');
    expect(acceptDecimalInput('12.')).toBe('12.');
    expect(acceptDecimalInput('')).toBe('');
    expect(acceptDecimalInput(' 2 ')).toBe('2');
  });
  it('rejects commas, a second point, letters and extra places instead of rewriting them', () => {
    expect(acceptDecimalInput('1,000')).toBeNull();
    expect(acceptDecimalInput('1,5')).toBeNull();
    expect(acceptDecimalInput('1.2.3')).toBeNull();
    expect(acceptDecimalInput('1e3')).toBeNull();
    expect(acceptDecimalInput('-1')).toBeNull();
    expect(acceptDecimalInput('1.2345')).toBeNull();
    expect(acceptDecimalInput('1.25', 2)).toBe('1.25');
    expect(acceptDecimalInput('1.5', 0)).toBeNull();
  });
});
