import { describe, expect, it } from 'vitest';

import { canCreateShop, newShopId, SHOP_ID_MAX, shopIdFrom } from './shop-id.js';

describe('shopIdFrom', () => {
  it.each([
    ['Shree Aluminium & Hardware', 'shree-aluminium-hardware'],
    ['  My Shop!  ', 'my-shop'],
    ['Café Ñandú', 'cafe-nandu'],
    ['---a--b---', 'a-b'],
    ['!!!', ''],
    ['', ''],
    ['   ', ''],
    ['shree-aluminium', 'shree-aluminium'],
    ['दुकान 24', '24'],
  ])('%j → %j', (input, expected) => expect(shopIdFrom(input)).toBe(expected));

  it('gives the same result when run twice', () => {
    const once = shopIdFrom('Shree Aluminium & Hardware');
    expect(shopIdFrom(once)).toBe(once);
  });

  it('caps at the maximum without leaving a trailing hyphen', () => {
    const id = shopIdFrom('a'.repeat(79) + ' b');
    expect(id.length).toBeLessThanOrEqual(SHOP_ID_MAX);
    expect(id.endsWith('-')).toBe(false);
    expect(shopIdFrom('x'.repeat(200))).toHaveLength(SHOP_ID_MAX);
  });
});

describe('canCreateShop', () => {
  it('needs only a name of 2+ characters', () => {
    expect(canCreateShop('AB')).toBe(true);
    expect(canCreateShop('श्री')).toBe(true);
    expect(canCreateShop(' A ')).toBe(false);
    expect(canCreateShop('')).toBe(false);
  });
});

describe('newShopId', () => {
  it.each(['Shree Aluminium', 'श्री हार्डवेयर', '!!', 'x'.repeat(200), 'a'.repeat(67) + ' b'])('makes an ID the server keeps as it is for %j', (name) => {
    const id = newShopId(name);
    expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(id.length).toBeLessThanOrEqual(SHOP_ID_MAX);
    expect(shopIdFrom(id)).toBe(id);
  });

  it('starts with the name and differs every time', () => {
    expect(newShopId('Shree Aluminium')).toMatch(/^shree-aluminium-[a-z0-9]{8}$/);
    expect(newShopId('श्री')).toMatch(/^shop-/);
    expect(newShopId('Shop')).not.toBe(newShopId('Shop'));
  });
});
