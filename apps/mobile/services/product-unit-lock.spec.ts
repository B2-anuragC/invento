import { describe, expect, it } from 'vitest';

import { unitLocked } from './product-unit-lock';

describe('unitLocked', () => {
  it('is open before stock is loaded or recorded', () => {
    expect(unitLocked(null, 0)).toBe(false);
    expect(unitLocked({ createdAt: null }, 0)).toBe(false);
    expect(unitLocked({}, 0)).toBe(false);
  });

  it('locks once opening stock is recorded', () => {
    expect(unitLocked({ createdAt: '2026-12-01T10:00:00.000Z' }, 0)).toBe(true);
  });

  it('locks when there is stock history', () => {
    expect(unitLocked({ createdAt: null }, 2)).toBe(true);
  });
});
