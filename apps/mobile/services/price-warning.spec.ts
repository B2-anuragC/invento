import { describe, expect, it } from 'vitest';
import { sellingPriceWarning } from './price-warning';

describe('sellingPriceWarning', () => {
  it('warns about a zero price or a price below cost', () => {
    expect(sellingPriceWarning('0', '10')).toContain('₹0');
    expect(sellingPriceWarning('0.00', '')).toContain('₹0');
    expect(sellingPriceWarning('8', '10')).toContain('below the purchase price');
  });
  it('stays quiet for empty fields and normal prices', () => {
    expect(sellingPriceWarning('', '10')).toBe('');
    expect(sellingPriceWarning('12', '10')).toBe('');
    expect(sellingPriceWarning('10', '10')).toBe('');
    expect(sellingPriceWarning('12', '')).toBe('');
  });
});
