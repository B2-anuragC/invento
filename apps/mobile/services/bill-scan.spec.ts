import { describe, expect, it } from 'vitest';
import type { SaleBillScan, SaleScanLine } from '@invento/shared';
import { assignProduct, blankReviewLine, blockingLines, boxLayout, initialReviewLines, learnedAliasesFrom, linesNeeding, moveRegion, nextOf, resizeRegion, productChoices, rematchUnpicked, reviewLayout, reviewLineError, reviewStatus, rowAction, suggestSku, toQuickLines, withFinishWeights, type ReviewLine } from './bill-scan';

const products = [
  { id: 'rice', name: 'Rice', sku: 'RICE-1', unit: 'KG', sellingPrice: '50', status: 'ACTIVE', sellingOptions: [{ id: 'rice-bag', unit: 'BOX', sellingPrice: '1200' }] },
  { id: 'eggs', name: 'Eggs', sku: 'EGG-1', unit: 'PIECE', sellingPrice: '7', status: 'ACTIVE' },
  { id: 'old', name: 'Old soap', sku: 'SOAP', unit: 'PIECE', sellingPrice: '30', status: 'INACTIVE' },
];
const scanned = (extra: Partial<SaleScanLine>): SaleScanLine => ({ id: 'l1', text: '', name: 'rice', quantity: '2', unit: null, rate: '48', amount: '96', box: null, readConfidence: 0.99, confidence: 0.99, match: { productId: 'rice', source: 'exact' }, candidates: [], ...extra });
const scan = (lines: SaleScanLine[]): SaleBillScan => ({ image: { url: '/files/x/original', width: 100, height: 100 }, lines, written: { date: null, customerName: null, total: null }, warnings: [] });

describe('initialReviewLines', () => {
  it('uses the written quantity and rate for a matched line', () => {
    const [line] = initialReviewLines(scan([scanned({})]), products);
    expect(line).toMatchObject({ productId: 'rice', quantity: '2', price: '48.00', included: true, confirmed: false });
  });

  it('works out the rate from the amount, else uses the product price', () => {
    expect(initialReviewLines(scan([scanned({ rate: null, amount: '150', quantity: '3' })]), products)[0].price).toBe('50.00');
    expect(initialReviewLines(scan([scanned({ rate: null, amount: null })]), products)[0].price).toBe('50.00');
  });

  it('converts a written unit into the product unit', () => {
    const [line] = initialReviewLines(scan([scanned({ quantity: '500', unit: 'GRAM', rate: '0.06' })]), products);
    expect(line).toMatchObject({ quantity: '0.5', price: '60.00', converted: '500 g → 0.5 kg' });
  });

  it('leaves the product empty for no match or an inactive product', () => {
    const lines = initialReviewLines(scan([scanned({ match: null }), scanned({ id: 'l2', match: { productId: 'old', source: 'fuzzy' } })]), products);
    expect(lines.map((line) => line.productId)).toEqual([null, null]);
    expect(lines[0].price).toBe('48.00');
  });
});

describe('review status', () => {
  const line = (extra: Partial<ReviewLine> = {}, confidence = 0.99): ReviewLine => ({ ...initialReviewLines(scan([scanned({ confidence })]), products)[0], ...extra });

  it('follows the confidence band until the person confirms', () => {
    expect(reviewStatus(line(), products[0])).toBe('ready');
    expect(reviewStatus(line({}, 0.8), products[0])).toBe('check');
    expect(reviewStatus(line({}, 0.5), products[0])).toBe('pick');
    expect(reviewStatus(line({ confirmed: true }, 0.5), products[0])).toBe('ready');
    expect(reviewStatus(line({ included: false }), products[0])).toBe('removed');
  });

  it('flags bad values and missing products', () => {
    expect(reviewLineError(line({ productId: null }), undefined)).toBe('Choose the product for this line.');
    expect(reviewLineError(line({ quantity: '0' }), products[0])).toBe('Enter a quantity greater than zero.');
    expect(reviewLineError(line({ price: '' }), products[0])).toBe('Enter a price greater than zero.');
    const egg = assignProduct(line(), products[1]);
    expect(reviewLineError({ ...egg, quantity: '1.5' }, products[1])).toBe('Enter a whole number of pieces.');
    expect(reviewStatus(line({ quantity: 'x' }), products[0])).toBe('fix');
    expect(blockingLines([line(), line({ id: 'b', productId: null }), line({ id: 'c', included: false, productId: null })], products).map((entry) => entry.id)).toEqual(['b']);
  });
});

describe('toQuickLines', () => {
  it('drops removed lines and merges the same product at the same price', () => {
    const base = initialReviewLines(scan([scanned({})]), products)[0];
    const lines: ReviewLine[] = [
      base,
      { ...base, id: 'b', quantity: '1.5' },
      { ...base, id: 'c', price: '55' },
      { ...base, id: 'd', included: false },
      { ...base, id: 'e', productId: 'rice', optionId: 'rice-bag', quantity: '1', price: '1200' },
    ];
    expect(toQuickLines(lines)).toEqual([
      { productId: 'rice', quantity: '3.5', price: '48.00' },
      { productId: 'rice', quantity: '2', price: '55.00' },
      { productId: 'rice', optionId: 'rice-bag', quantity: '1', price: '1200.00' },
    ]);
  });
});

describe('boxLayout', () => {
  it('places a box on a letterboxed image', () => {
    // A 200×100 image in a 100×100 view is shown 100×50, 25 from the top.
    expect(boxLayout({ x: 0.5, y: 0.5, width: 0.5, height: 0.2 }, { width: 200, height: 100 }, { width: 100, height: 100 })).toEqual({ left: 50, top: 50, width: 50, height: 10 });
  });
});

describe('suggestSku and productChoices', () => {
  it('makes a unique SKU from the name', () => {
    expect(suggestSku('Surf Excel 1kg', [])).toBe('SURF-EXCE-1KG');
    expect(suggestSku('Maggi', ['maggi'])).toBe('MAGGI-1');
    expect(suggestSku('चीनी', ['ITEM'])).toBe('ITEM-1');
  });
  it('offers candidates first, then searches active products', () => {
    const line = { ...initialReviewLines(scan([scanned({ match: null, candidates: [{ productId: 'eggs', score: 0.6 }, { productId: 'old', score: 0.5 }] })]), products)[0] };
    expect(productChoices(line, products, '').map((product) => product.id)).toEqual(['eggs']);
    expect(productChoices(line, products, 'ric').map((product) => product.id)).toEqual(['rice']);
    expect(productChoices({ ...line, scanned: { ...line.scanned, candidates: [] } }, products, '').map((product) => product.id)).toEqual(['eggs', 'rice']);
  });
});

describe('rematchUnpicked', () => {
  it('matches lines left without a product once the products load', () => {
    const bill = scan([scanned({}), scanned({ id: 'l2', name: 'eggs', match: { productId: 'eggs', source: 'exact' }, quantity: '6', rate: '7', amount: '42' })]);
    const before = initialReviewLines(bill, []);
    expect(before.map((line) => line.productId)).toEqual([null, null]);
    const removed = before.map((line) => (line.id === 'l2' ? { ...line, included: false } : line));
    const after = rematchUnpicked(removed, bill, products);
    expect(after.map((line) => line.productId)).toEqual(['rice', 'eggs']);
    expect(after[1].included).toBe(false);
  });

  it('keeps a product the person already chose', () => {
    const bill = scan([scanned({})]);
    const chosen = { ...assignProduct(initialReviewLines(bill, [])[0], products[1]), confirmed: true };
    expect(rematchUnpicked([chosen], bill, products)[0]).toBe(chosen);
  });
});

describe('the review list', () => {
  const shop = [
    ...products,
    { id: 'top-s', name: '3 Track Top Silver', sku: 'TT-S', unit: 'FOOT', sellingPrice: '0', status: 'ACTIVE', finishId: 'silver', section: '3 Track Top' },
    { id: 'bot-s', name: '3 Track Bottom Silver', sku: 'TB-S', unit: 'FOOT', sellingPrice: '0', status: 'ACTIVE', finishId: 'silver', section: '3 Track Bottom' },
    { id: 'lock-c', name: 'Interlock Color', sku: 'IL-C', unit: 'FOOT', sellingPrice: '0', status: 'ACTIVE', finishId: 'color', section: 'Interlock' },
    { id: 'kg-s', name: 'Aluminium Silver', sku: 'ALU-KG-SILVER', unit: 'KG', sellingPrice: '280', status: 'ACTIVE', finishId: 'silver', section: null },
    { id: 'kg-c', name: 'Aluminium Color', sku: 'ALU-KG-COLOR', unit: 'KG', sellingPrice: '320', status: 'ACTIVE', finishId: 'color', section: null },
  ];
  const cut = (id: string, productId: string, pieces: string, feet = '', extra: Partial<ReviewLine> = {}) => line(id, productId, '', '', { section: true, pieces, feet, ...extra });
  const finishes = [{ id: 'silver', name: 'Silver' }, { id: 'color', name: 'Color' }, { id: 'wooden', name: 'Wooden' }];
  const line = (id: string, productId: string | null, quantity: string, price: string, extra: Partial<ReviewLine> = {}): ReviewLine => ({ id, scanned: scanned({ id, confidence: 0.99, match: null }), included: true, productId, quantity, price, confirmed: false, ...extra });
  const bill = [
    cut('1', 'top-s', '12'),
    line('2', 'eggs', '3', '7.00', { scanned: scanned({ id: '2', confidence: 0.8 }) }),
    line('3', 'kg-s', '22.8', '280.00'),
    cut('4', 'bot-s', '8', '5'),
    line('5', null, '20', '85.00'),
    line('6', 'kg-c', '6.2', '320.00'),
    cut('7', 'lock-c', '', '6'),
  ];

  it('puts each finish in its own group, weight first, in the shop order, and leaves the rest in bill order', () => {
    const { groups, rest } = reviewLayout(bill, shop, finishes);
    expect(groups.map((group) => [group.name, group.lines.map((entry) => entry.id)])).toEqual([['Silver', ['3', '1', '4']], ['Color', ['6', '7']]]);
    expect(groups[0]).toMatchObject({ sections: 2, kg: 22.8, rate: '280.00', action: 'done' });
    expect(groups[0].amount).toBeCloseTo(6384);
    expect(rest.map((entry) => entry.id)).toEqual(['2', '5']);
  });

  it('counts only kept sections and takes the most urgent colour', () => {
    const removed = bill.map((entry) => (entry.id === '4' ? { ...entry, included: false } : entry));
    expect(reviewLayout(removed, shop, finishes).groups[0]).toMatchObject({ sections: 1, kg: 22.8 });
    const unsure = bill.map((entry) => (entry.id === '4' ? { ...entry, scanned: scanned({ id: '4', confidence: 0.8 }) } : entry));
    expect(reviewLayout(unsure, shop, finishes).groups[0].action).toBe('ok');
    const unweighed = bill.map((entry) => (entry.id === '3' ? { ...entry, quantity: '' } : entry));
    expect(reviewLayout(unweighed, shop, finishes).groups[0].action).toBe('choose');
  });

  it('says what the button on each row does', () => {
    expect(rowAction(bill[0], shop[3])).toBe('done');
    expect(rowAction(bill[1], shop[1])).toBe('ok');
    expect(rowAction(bill[4], undefined)).toBe('choose');
    expect(rowAction({ ...bill[0], feet: 'x' }, shop[3])).toBe('fix');
    expect(rowAction({ ...bill[4], included: false }, undefined)).toBe('undo');
  });

  it('counts what is left and steps through it', () => {
    expect(linesNeeding(bill, shop)).toEqual({ check: ['2'], fix: ['5'], choosing: true });
    expect(linesNeeding([{ ...bill[2], price: '' }], shop).choosing).toBe(false);
    expect(nextOf(['a', 'b'], null)).toBe('a');
    expect(nextOf(['a', 'b'], 'a')).toBe('b');
    expect(nextOf(['a', 'b'], 'b')).toBe('a');
    expect(nextOf([], 'a')).toBeNull();
  });

  it('starts an added line with nothing chosen, and never learns a name from it', () => {
    const added = blankReviewLine('new');
    expect(rowAction(added, undefined)).toBe('choose');
    const chosen = { ...assignProduct(added, shop[1]), confirmed: true };
    expect(chosen).toMatchObject({ productId: 'eggs', quantity: '', price: '7.00' });
    expect(rowAction(chosen, shop[1])).toBe('fix');
    expect(rowAction({ ...chosen, quantity: '2' }, shop[1])).toBe('done');
    expect(learnedAliasesFrom([{ ...chosen, quantity: '2' }])).toEqual([]);
  });

  it('puts the sections under the weight of their finish on the bill', () => {
    expect(toQuickLines(bill.filter((entry) => entry.productId), shop)).toEqual([
      { productId: 'eggs', quantity: '3', price: '7.00' },
      { productId: 'kg-s', quantity: '22.8', price: '280.00', sections: [{ productId: 'top-s', pieces: '12', feet: '' }, { productId: 'bot-s', pieces: '8', feet: '5' }] },
      { productId: 'kg-c', quantity: '6.2', price: '320.00', sections: [{ productId: 'lock-c', pieces: '', feet: '6' }] },
    ]);
    // The same section written twice is added up; a finish whose weight was removed waits for its kg.
    expect(toQuickLines([cut('1', 'top-s', '3', '2'), cut('2', 'top-s', '1', '4.5')], shop)).toEqual([{ productId: 'kg-s', quantity: '', price: '280.00', sections: [{ productId: 'top-s', pieces: '4', feet: '6.5' }] }]);
  });

  const read = (id: string, productId: string, extra: Partial<SaleScanLine>) => scanned({ id, quantity: null, unit: null, rate: null, amount: null, match: { productId, source: 'ai' }, ...extra });

  it('never takes pieces or feet as a weight', () => {
    const lines = initialReviewLines(scan([read('a', 'kg-s', { quantity: '82.5', unit: 'KG', rate: '285' }), read('b', 'top-s', { pieces: 8, feet: '5' }), read('c', 'bot-s', { quantity: '4', unit: 'PIECE' }), read('d', 'top-s', { quantity: '6', unit: 'FOOT' }), read('e', 'bot-s', { quantity: '3' })]), shop);
    expect(lines.map((entry) => [entry.quantity, entry.price, entry.pieces, entry.feet])).toEqual([['82.5', '285.00', undefined, undefined], ['', '', '8', '5'], ['', '', '4', ''], ['', '', '', '6'], ['', '', '3', '']]);
    expect(lines.map((entry) => rowAction(entry, shop.find((product) => product.id === entry.productId)))).toEqual(['done', 'done', 'done', 'done', 'done']);
    // "Silver 4 pcs" has no weight yet.
    expect(assignProduct(blankReviewLine('x'), shop[6]).quantity).toBe('');
    expect(initialReviewLines(scan([read('a', 'kg-s', { quantity: '4', unit: 'PIECE' })]), shop)[0].quantity).toBe('');
  });

  it('adds up the weights written beside the sections into one line for the finish', () => {
    const lines = initialReviewLines(scan([read('a', 'top-s', { quantity: '12.4', unit: 'KG', rate: '280', pieces: 3 }), read('b', 'bot-s', { quantity: '10.4', unit: 'KG', rate: '280' })]), shop);
    expect(lines.map((entry) => [entry.productId, entry.quantity, entry.price])).toEqual([['kg-s', '22.8', '280.00'], ['top-s', '', ''], ['bot-s', '', '']]);
    expect(rowAction(lines[0], shop[6])).toBe('done');
    // One without a weight, or a different rate: the sum is shown for a check.
    const partly = initialReviewLines(scan([read('a', 'top-s', { quantity: '12.4', unit: 'KG', rate: '280' }), read('b', 'bot-s', { pieces: 2 })]), shop);
    expect(rowAction(partly[0], shop[6])).toBe('ok');
    const none = initialReviewLines(scan([read('b', 'bot-s', { pieces: 2 })]), shop);
    expect(reviewLineError(none[0], shop[6])).toBe('Enter the total weight in kg.');
    // The added line goes when its last section becomes another product.
    expect(withFinishWeights([none[0], assignProduct(none[1], shop[1])], shop).map((entry) => entry.productId)).toEqual(['eggs']);
  });
});

describe('marking the bill by hand', () => {
  const start = { x: 0.2, y: 0.2, width: 0.4, height: 0.4 };
  it('moves the rectangle without leaving the photo', () => {
    expect(moveRegion(start, 0.1, -0.1)).toEqual({ x: expect.closeTo(0.3), y: expect.closeTo(0.1), width: 0.4, height: 0.4 });
    expect(moveRegion(start, 2, -2)).toEqual({ x: 0.6, y: 0, width: 0.4, height: 0.4 });
  });
  it('drags one corner and keeps the opposite one, never smaller than the minimum', () => {
    const grown = resizeRegion(start, 'br', 0.2, 0.3);
    expect(grown).toEqual({ x: 0.2, y: 0.2, width: expect.closeTo(0.6), height: expect.closeTo(0.7) });
    const pulled = resizeRegion(start, 'tl', 0.9, 0.9);
    expect(pulled.x + pulled.width).toBeCloseTo(0.6);
    expect(pulled.width).toBeCloseTo(0.12);
    expect(pulled.height).toBeCloseTo(0.12);
    expect(resizeRegion(start, 'tr', 5, -5)).toEqual({ x: 0.2, y: 0, width: 0.8, height: expect.closeTo(0.6) });
  });
});
