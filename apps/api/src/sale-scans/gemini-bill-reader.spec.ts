import { ConfigService } from '@nestjs/config';
import { BillReader } from './bill-reader.js';
import { GeminiBillReader, GeminiReadingSchema, toBillReading, type GeminiReading } from './gemini-bill-reader.js';

const line = (box_2d: number[]): GeminiReading['lines'][number] => ({
  text: 'Chawal 5kg @60 = 300', name: 'Chawal', quantity: 5, unit: 'KG', rate: 60, amount: 300,
  box_2d, readConfidence: 0.9, catalogIndex: 0, catalogConfidence: 0.9,
});

describe('toBillReading', () => {
  it('converts 0–1000 [ymin, xmin, ymax, xmax] boxes to pixels of the image Gemini saw', () => {
    const reading = toBillReading({ isSaleBill: true, lines: [line([100, 50, 200, 950])], written: { date: null, customerName: null, total: 300 } }, { width: 800, height: 1200 });
    expect(reading.lines[0].box).toEqual({ x: 40, y: 120, width: 720, height: 120 });
    expect(reading.lines[0]).not.toHaveProperty('box_2d');
    expect(reading.written.total).toBe(300);
  });

  it('clamps boxes outside the image and accepts swapped corners', () => {
    const [{ box }] = toBillReading({ isSaleBill: true, lines: [line([1100, 600, -20, 100])], written: { date: null, customerName: null, total: null } }, { width: 1000, height: 1000 }).lines;
    expect(box).toEqual({ x: 100, y: 0, width: 500, height: 1000 });
  });

  it('rejects a box that is not four numbers', () => {
    expect(() => GeminiReadingSchema.parse({ isSaleBill: true, lines: [line([1, 2, 3])], written: { date: null, customerName: null, total: null } })).toThrow();
  });
});

describe('BillReader provider', () => {
  const reader = (env: Record<string, string>) => {
    const config = new ConfigService(env);
    return new BillReader(config, new GeminiBillReader(config));
  };

  it('uses Claude when only its key is set, and is off with no key', () => {
    expect(reader({ ANTHROPIC_API_KEY: 'a' })).toMatchObject({ provider: 'anthropic', configured: true });
    expect(reader({})).toMatchObject({ provider: 'anthropic', configured: false });
  });

  it('uses Gemini when only its key is set', () => {
    expect(reader({ GEMINI_API_KEY: 'g' })).toMatchObject({ provider: 'gemini', configured: true });
  });

  it('follows BILL_SCAN_PROVIDER when both keys are set', () => {
    expect(reader({ ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g' }).provider).toBe('anthropic');
    expect(reader({ ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g', BILL_SCAN_PROVIDER: 'gemini' }).provider).toBe('gemini');
    expect(reader({ ANTHROPIC_API_KEY: 'a', BILL_SCAN_PROVIDER: 'gemini' }).configured).toBe(false);
  });
});
