import { SHOP_ID_RULE_MESSAGE, shopIdFrom } from '@invento/shared';
import { describe, expect, it } from 'vitest';

import { shopIdHint } from './shop-id-hint';

describe('shopIdHint', () => {
  it('says nothing before a name is typed', () => {
    expect(shopIdHint('', '')).toBe('');
    expect(shopIdHint('   ', '')).toBe('');
  });

  it('explains the rule when a Hindi name leaves the ID empty', () => {
    const name = 'श्री हार्डवेयर';
    expect(shopIdHint(name, shopIdFrom(name))).toBe(SHOP_ID_RULE_MESSAGE);
  });

  it('explains the rule when the ID is one character', () => {
    expect(shopIdHint('Shree', 'a')).toBe(SHOP_ID_RULE_MESSAGE);
  });

  it('says nothing once the ID is long enough', () => {
    expect(shopIdHint('Shree Aluminium', 'shree-aluminium')).toBe('');
  });
});
