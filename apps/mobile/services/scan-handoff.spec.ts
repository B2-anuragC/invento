import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('scanned bill hand-off', () => {
  let handoff: typeof import('./scan-handoff');
  beforeEach(async () => {
    vi.resetModules();
    handoff = await import('./scan-handoff');
  });
  const bill = { lines: [{ productId: 'rice', quantity: '2', price: '50.00' }], referenceImage: '/files/abc/original', customerName: null, businessId: 'shop-1' };

  it('delivers the bill once, to the same business', () => {
    handoff.sendScannedBill(bill);
    expect(handoff.receiveScannedBill('shop-2')).toBeNull();
    expect(handoff.receiveScannedBill(undefined)).toBeNull();
    expect(handoff.receiveScannedBill('shop-1')).toEqual(bill);
    expect(handoff.receiveScannedBill('shop-1')).toBeNull();
  });
});
