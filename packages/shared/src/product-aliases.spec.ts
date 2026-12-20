import { describe, expect, it } from 'vitest';
import { aliasNamesByProduct, cleanLearnedAliases, mergeLearnedAliases, normaliseAlias, type ProductAliasRecord } from './product-aliases.js';
import { ALIAS_SCORE, matchLine, type MatchProduct } from './sale-scan-match.js';
import { billRequestText } from './sale-scan-reading.js';

const silver: MatchProduct = { id: 'alu-silver', name: 'Aluminium Silver', sku: 'ALU-S', unit: 'PIECE', sellingOptions: [{ id: 'alu-box', name: 'Box', unit: 'BOX' }] };
const black: MatchProduct = { id: 'alu-black', name: 'Aluminium Black', sku: 'ALU-B', unit: 'PIECE', sellingOptions: [] };
const products = [silver, black];
let next = 0;
const newId = () => `alias-${++next}`;
const at = '2026-12-20T10:00:00.000Z';

describe('normaliseAlias and cleanLearnedAliases', () => {
  it('cleans names the way the matcher does and refuses too short or too long ones', () => {
    expect(normaliseAlias('  ALU-SADA. ')).toBe('alu sada');
    expect(normaliseAlias('अलु सादा')).toBe('अलु सादा');
    expect(normaliseAlias('a')).toBe('');
    expect(normaliseAlias('x'.repeat(81))).toBe('');
  });

  it('keeps one entry per name, the last one, and drops entries without a product', () => {
    const cleaned = cleanLearnedAliases([
      { written: 'Alu Sada', productId: 'alu-black' },
      { written: 'alu  sada', productId: 'alu-silver' },
      { written: 'Kala', productId: '' },
    ]);
    expect(cleaned).toEqual([{ written: 'alu sada', productId: 'alu-silver', sellingOptionId: null, normalized: 'alu sada' }]);
  });
});

describe('mergeLearnedAliases', () => {
  it('adds a new name, counts a repeat and lets a correction replace the meaning', () => {
    const first = mergeLearnedAliases([], [{ written: 'Alu Sada', productId: 'alu-silver' }], at, newId);
    expect(first).toMatchObject([{ alias: 'Alu Sada', normalized: 'alu sada', productId: 'alu-silver', source: 'SCAN', timesConfirmed: 1 }]);
    const again = mergeLearnedAliases(first, [{ written: 'ALU SADA', productId: 'alu-silver' }], '2026-12-21T10:00:00.000Z', newId);
    expect(again).toMatchObject([{ id: first[0].id, alias: 'Alu Sada', timesConfirmed: 2, lastUsedAt: '2026-12-21T10:00:00.000Z' }]);
    const corrected = mergeLearnedAliases(again, [{ written: 'Alu sada', productId: 'alu-black' }], at, newId);
    expect(corrected).toMatchObject([{ id: first[0].id, alias: 'Alu sada', productId: 'alu-black', timesConfirmed: 1 }]);
    expect(first[0].timesConfirmed).toBe(1);
  });
});

describe('matching with aliases', () => {
  const aliases: ProductAliasRecord[] = mergeLearnedAliases([], [{ written: 'Alu Sada', productId: 'alu-silver' }, { written: 'Alu Sada Peti', productId: 'alu-silver', sellingOptionId: 'alu-box' }], at, newId);
  const read = (name: string, unit: string | null = null) => ({ name, unit, readConfidence: 1, catalogIndex: null, catalogConfidence: null });

  it('matches a name the shop taught it, though the spelling looks nothing like the product', () => {
    expect(matchLine(read('Alu Sada'), products, products).match).toBeNull();
    const learned = matchLine(read('alu sada'), products, products, aliases);
    expect(learned.match).toEqual({ productId: 'alu-silver', source: 'alias' });
    expect(learned.confidence).toBe(ALIAS_SCORE);
  });

  it('uses the remembered pack or box when the bill writes no unit, and the written unit when it does', () => {
    expect(matchLine(read('Alu Sada Peti'), products, products, aliases).match).toEqual({ productId: 'alu-silver', optionId: 'alu-box', source: 'alias' });
    expect(matchLine(read('Alu Sada Peti', 'PIECE'), products, products, aliases).match).toEqual({ productId: 'alu-silver', source: 'alias' });
  });

  it('counts a near spelling of an alias as a fuzzy match, and ignores aliases of products not offered', () => {
    expect(matchLine(read('alu sadaa'), products, products, aliases).match?.source).toBe('fuzzy');
    expect(matchLine(read('alu sada'), [black], [black], aliases).match).toBeNull();
  });

  it('tells the reader the names the shop writes, most confirmed first', () => {
    const names = aliasNamesByProduct([...aliases, { productId: 'alu-silver', alias: 'Chandi Alu', timesConfirmed: 9 }]);
    expect(names.get('alu-silver')).toEqual(['Chandi Alu', 'Alu Sada', 'Alu Sada Peti']);
    expect(billRequestText({ width: 10, height: 10 }, [{ name: 'Aluminium Silver', unit: 'PIECE', price: '120.00', aliases: names.get('alu-silver') }]))
      .toContain('0 · Aluminium Silver · PIECE · ₹120.00 · also written: Chandi Alu, Alu Sada, Alu Sada Peti');
  });
});
