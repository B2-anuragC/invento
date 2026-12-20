import { describe, expect, it } from 'vitest';
import {
  buildScanProposal, GEMINI_READER_INSTRUCTIONS, geminiToBillReading, NOT_A_SALE_BILL_MESSAGE, parseGeminiReading, type GeminiReading,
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

  it('refuses a photo that is not a sale bill', () => {
    expect(() => buildScanProposal({ reading: { isSaleBill: false, lines: [], written }, products: [], catalogue: [], image, seen: image, newId })).toThrow(NOT_A_SALE_BILL_MESSAGE);
  });
});
