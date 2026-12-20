import { describe, expect, it } from 'vitest';
import { matchLine, nameSimilarity, normaliseName, optionForUnit, type MatchProduct, type ReadLine } from './sale-scan-match.js';

const products: MatchProduct[] = [
  { id: 'rice', name: 'Basmati Rice', sku: 'RICE-1', unit: 'KG', sellingOptions: [{ id: 'rice-500', name: 'Half kg', unit: 'GRAM' }] },
  { id: 'sugar', name: 'Sugar', sku: 'SUG-1', unit: 'KG', sellingOptions: [] },
  { id: 'dal', name: 'Toor Dal', sku: 'DAL-1', unit: 'KG', sellingOptions: [] },
  { id: 'oil', name: 'Mustard Oil 1L', sku: 'OIL-1', unit: 'PIECE', sellingOptions: [] },
];
const line = (extra: Partial<ReadLine>): ReadLine => ({ name: '', unit: null, readConfidence: 0.98, catalogIndex: null, catalogConfidence: null, ...extra });

describe('normaliseName and nameSimilarity', () => {
  it('keeps letters and digits in any script', () => {
    expect(normaliseName('  Toor-Dal  (1kg) ')).toBe('toor dal 1kg');
    expect(normaliseName('चावल!')).toBe('चावल');
  });
  it('scores spelling mistakes and contained names', () => {
    expect(nameSimilarity('suger', 'Sugar')).toBeGreaterThan(0.4);
    expect(nameSimilarity('rice', 'Basmati Rice')).toBeGreaterThanOrEqual(0.6);
    expect(nameSimilarity('soap', 'Sugar')).toBeLessThan(0.3);
    expect(nameSimilarity('', 'Sugar')).toBe(0);
  });
});

describe('matchLine', () => {
  it('matches an exact name or SKU with the read confidence', () => {
    const result = matchLine(line({ name: 'sugar' }), products, products);
    expect(result.match).toEqual({ productId: 'sugar', source: 'exact' });
    expect(result.confidence).toBeCloseTo(0.98);
    expect(matchLine(line({ name: 'DAL-1' }), products, products).match?.productId).toBe('dal');
  });

  it('matches a normalised name', () => {
    expect(matchLine(line({ name: 'toor-dal' }), products, products).match).toEqual({ productId: 'dal', source: 'name' });
  });

  it('matches a misspelling with lower confidence', () => {
    const result = matchLine(line({ name: 'tur dal' }), products, products);
    expect(result.match?.productId).toBe('dal');
    expect(result.match?.source).toBe('fuzzy');
    expect(result.confidence).toBeLessThan(0.95);
  });

  it('uses the reader\'s catalogue pick for a local name the spelling cannot match', () => {
    const result = matchLine(line({ name: 'chawal', catalogIndex: 0, catalogConfidence: 0.9 }), products, products);
    expect(result.match).toEqual({ productId: 'rice', source: 'ai' });
    expect(result.confidence).toBeGreaterThan(0.8);
    expect(result.confidence).toBeLessThan(0.9);
  });

  it('ignores a catalogue index outside the catalogue', () => {
    const result = matchLine(line({ name: 'chawal', catalogIndex: 42, catalogConfidence: 0.99 }), products, products);
    expect(result.match).toBeNull();
    expect(result.confidence).toBeLessThan(0.7);
  });

  it('offers candidates but no match for an unknown item', () => {
    const result = matchLine(line({ name: 'Surf excel' }), products, products);
    expect(result.match).toBeNull();
    expect(result.candidates.length).toBeLessThanOrEqual(5);
  });

  it('picks the selling option for a different unit', () => {
    expect(matchLine(line({ name: 'Basmati Rice', unit: 'GRAM' }), products, products).match).toEqual({ productId: 'rice', optionId: 'rice-500', source: 'exact' });
    expect(optionForUnit(products[0], 'KG')).toBeUndefined();
    expect(optionForUnit(products[1], 'GRAM')).toBeUndefined();
  });

  it('lowers confidence when the reader was unsure of the text', () => {
    expect(matchLine(line({ name: 'sugar', readConfidence: 0.5 }), products, products).confidence).toBeCloseTo(0.5);
  });
});
