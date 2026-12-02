import { describe, expect, it } from 'vitest';

import { ACTIVITY_ACTIONS, ACTIVITY_TYPES, activityLabel, isActivityType } from './activity.js';

describe('activity actions', () => {
  it('gives every action a label and a known type (SH-ACT-01)', () => {
    const types = ACTIVITY_TYPES.map((t) => t.key);
    for (const [code, action] of Object.entries(ACTIVITY_ACTIONS)) {
      expect(action.label.trim(), code).not.toBe('');
      expect(types, code).toContain(action.type);
    }
  });

  it('labels known codes and falls back for unknown ones (SH-ACT-02)', () => {
    expect(activityLabel('SALE_CREATED')).toBe('Created sale');
    expect(activityLabel('PURCHASE_PAYMENT')).toBe('Recorded payment');
    expect(activityLabel('X_Y')).toBe('X Y');
  });

  it('lists the filter types in a fixed order (SH-ACT-03)', () => {
    expect(ACTIVITY_TYPES.map((t) => t.key)).toEqual(['sale', 'purchase', 'product', 'stock', 'customer', 'supplier', 'settings']);
    expect(isActivityType('sale')).toBe(true);
    expect(isActivityType('member')).toBe(false);
  });
});
