import { describe, expect, it } from 'vitest';
import {
  buildFoundBills, buildScanProposal, chosenBillNote, GEMINI_FINDER_INSTRUCTIONS, geminiToBillFinding, parseGeminiFinding, GEMINI_READER_INSTRUCTIONS, geminiToBillReading, NOT_A_SALE_BILL_MESSAGE, parseGeminiReading, type GeminiReading,
} from './sale-scan-reading.js';
import type { MatchProduct } from './sale-scan-match.js';

const geminiLine = (box_2d: number[]): GeminiReading['lines'][number] => ({
  text: 'Chawal 5kg @60 = 300', name: 'Chawal', quantity: 5, unit: 'KG', rate: 60, amount: 300,
  box_2d, readConfidence: 0.9, catalogIndex: 0, catalogConfidence: 0.9,
});
const written = { date: null, customerName: null, total: 300 };

describe('Gemini readings', () => {
  it('asks Gemini for 0–1000 boxes instead of pixels', () => {
    expect(GEMINI_READER_INSTRUCTIONS).toContain('box_2d');
    expect(GEMINI_READER_INSTRUCTIONS).not.toContain('absolute pixels');
  });

  it('converts 0–1000 [ymin, xmin, ymax, xmax] boxes to pixels of the image Gemini saw', () => {
    const reading = geminiToBillReading({ isSaleBill: true, lines: [geminiLine([100, 50, 200, 950])], written }, { width: 800, height: 1200 });
    expect(reading.lines[0].box).toEqual({ x: 40, y: 120, width: 720, height: 120 });
    expect(reading.lines[0]).not.toHaveProperty('box_2d');
  });

  it('clamps boxes outside the image and accepts swapped corners', () => {
    const [{ box }] = geminiToBillReading({ isSaleBill: true, lines: [geminiLine([1100, 600, -20, 100])], written }, { width: 1000, height: 1000 }).lines;
    expect(box).toEqual({ x: 100, y: 0, width: 500, height: 1000 });
  });

  it('accepts a well-formed answer and rejects a malformed one', () => {
    expect(parseGeminiReading({ isSaleBill: true, lines: [geminiLine([1, 2, 3, 4])], written }).lines).toHaveLength(1);
    expect(() => parseGeminiReading({ isSaleBill: true, lines: [geminiLine([1, 2, 3])], written })).toThrow(/box/);
    expect(() => parseGeminiReading({ isSaleBill: true, lines: [{ ...geminiLine([1, 2, 3, 4]), unit: 'BAG' }], written })).toThrow(/unit/);
    expect(() => parseGeminiReading({ lines: [], written })).toThrow(/isSaleBill/);
    expect(() => parseGeminiReading('nope')).toThrow();
  });
});

describe('buildScanProposal', () => {
  const rice: MatchProduct = { id: 'rice', name: 'Chawal', sku: 'RICE-1', unit: 'KG', sellingOptions: [] };
  const image = { url: 'file:///bill.jpg', width: 800, height: 1200 };
  let next = 0;
  const newId = () => `line-${++next}`;

  it('matches lines to products and keeps boxes as fractions of the photo', () => {
    const reading = geminiToBillReading({ isSaleBill: true, lines: [geminiLine([100, 50, 200, 950])], written }, image);
    const scan = buildScanProposal({ reading, products: [rice], catalogue: [rice], image, seen: image, newId });
    expect(scan.lines[0]).toMatchObject({ name: 'Chawal', quantity: '5', rate: '60', amount: '300', match: { productId: 'rice', source: 'exact' } });
    expect(scan.lines[0].box).toEqual({ x: 0.05, y: 0.1, width: 0.9, height: 0.1 });
    expect(scan.warnings).toEqual([]);
  });

  it('is sure of an aluminium section that has only pieces and feet, and never makes them a quantity', () => {
    const top: MatchProduct = { id: 'top', name: '3 Track Top Silver', sku: 'TT-S', unit: 'FOOT', sellingOptions: [] };
    const line = { ...geminiLine([100, 50, 200, 950]), text: '3 track top 8 pcs + 5 ft', name: '3 Track Top Silver', quantity: null, unit: null, rate: null, amount: null, pieces: 8, feet: 5 };
    const answer = parseGeminiReading({ isSaleBill: true, lines: [line], written });
    const [read] = buildScanProposal({ reading: geminiToBillReading(answer, image), products: [top], catalogue: [top], image, seen: image, newId }).lines;
    expect(read).toMatchObject({ quantity: null, pieces: 8, feet: '5', match: { productId: 'top' } });
    expect(read.confidence).toBeGreaterThan(0.85);
    expect(() => parseGeminiReading({ isSaleBill: true, lines: [{ ...line, pieces: 'eight' }], written })).toThrow(/line 1 pieces/);
  });

  it('refuses a photo that is not a sale bill', () => {
    expect(() => buildScanProposal({ reading: { isSaleBill: false, lines: [], written }, products: [], catalogue: [], image, seen: image, newId })).toThrow(NOT_A_SALE_BILL_MESSAGE);
  });
});

describe('finding the bills on a page', () => {
  const seen = { width: 1000, height: 2000 };
  const bill = (box_2d: number[], extra = {}) => ({ box_2d, customerName: null, date: null, total: null, items: null, ...extra });

  it('asks Gemini for 0–1000 boxes and checks the answer', () => {
    expect(GEMINI_FINDER_INSTRUCTIONS).toContain('box_2d');
    expect(GEMINI_FINDER_INSTRUCTIONS).not.toContain('- box: ');
    expect(() => parseGeminiFinding({ bills: [bill([0, 0, 10])] })).toThrow(/bill 1 box/);
    expect(() => parseGeminiFinding({})).toThrow(/bills/);
  });

  it('offers the bills top to bottom and drops boxes too small to be a bill', () => {
    const finding = geminiToBillFinding(parseGeminiFinding({ bills: [
      bill([500, 100, 900, 900], { customerName: ' Ramesh ', date: '2026-12-30', total: 12400, items: 8 }),
      bill([50, 100, 400, 900], { date: '30/12', items: 0 }),
      bill([950, 100, 960, 120]),
    ] }), seen);
    let n = 0;
    const bills = buildFoundBills({ finding, seen, newId: () => `b${++n}` });
    expect(bills.map((found) => found.box.y)).toEqual([0.05, 0.5]);
    expect(bills[1]).toMatchObject({ customerName: 'Ramesh', date: '2026-12-30', total: '12400', items: 8, box: { x: 0.1, y: 0.5, width: 0.8, height: 0.4 } });
    expect(bills[0]).toMatchObject({ date: null, items: null });
  });

  it('names the chosen bill as a rectangle on the 0 to 1000 scale', () => {
    expect(chosenBillNote({ x: 0.1, y: 0.5, width: 0.8, height: 0.4 })).toContain('[500, 100, 900, 900]');
    expect(chosenBillNote({ x: -0.2, y: 0.9, width: 1.5, height: 0.4 })).toContain('[900, 0, 1000, 1000]');
  });
});
