import { describe, expect, it } from 'vitest';
import { accountWithoutCosts, noLockSet, permissionsOnDevice, unlockFailureMessage, UNLOCK_FAILED_MESSAGE } from './cost-visibility-core';
import { withoutCosts, type OfflineSnapshot } from './offline-model';

describe('permissionsOnDevice', () => {
  it('drops the purchase-price permission until the phone shows costs', () => {
    expect(permissionsOnDevice(['products.view', 'pricing.view', 'pricing.manage'], false)).toEqual(['products.view', 'pricing.manage']);
    expect(permissionsOnDevice(['products.view', 'pricing.view'], true)).toEqual(['products.view', 'pricing.view']);
  });
});

describe('unlockFailureMessage', () => {
  it('says nothing when the person cancelled', () => {
    for (const error of ['user_cancel', 'system_cancel', 'app_cancel']) expect(unlockFailureMessage(error)).toBeNull();
  });
  it('knows a phone with no screen lock, which is not asked anything', () => {
    expect(noLockSet('not_enrolled')).toBe(true);
    expect(noLockSet('passcode_not_set')).toBe(true);
    expect(noLockSet('authentication_failed')).toBe(false);
    expect(noLockSet('user_cancel')).toBe(false);
  });
  it('keeps prices hidden after any other failure', () => {
    expect(unlockFailureMessage('authentication_failed')).toBe(UNLOCK_FAILED_MESSAGE);
    expect(unlockFailureMessage('lockout')).toContain('Too many tries');
  });
});

describe('accountWithoutCosts', () => {
  it('removes money at cost from the total, and each finish (sections have no money), and keeps the rest', () => {
    const figures = { purchaseAmount: '100.00', valueAtCost: '50.00', saleAmount: '70.00', valueAtSelling: '90.00' };
    const hidden = accountWithoutCosts({ total: figures, finishes: [{ ...figures, name: 'Silver', sections: [{ stock: '37.000', name: 'Interlock' }] }] });
    const gone = { purchaseAmount: null, valueAtCost: null, saleAmount: '70.00', valueAtSelling: '90.00' };
    expect(hidden.total).toEqual(gone);
    expect(hidden.finishes[0]).toMatchObject({ ...gone, name: 'Silver' });
    expect(hidden.finishes[0].sections[0]).toEqual({ stock: '37.000', name: 'Interlock' });
  });
});

describe('withoutCosts', () => {
  const product = { id: 'p1', name: 'Handle', purchasePrice: '40.00', sellingPrice: '60.00' };
  const view = {
    access: { role: 'OWNER', permissions: ['products.view', 'pricing.view'] },
    products: [product],
    purchases: [{ id: 'b1', total: '118.00', subtotal: '100.00', taxTotal: '18.00', amountPaid: '50.00', netTotal: '118.00', returnedTotal: '0.00', payments: [{ amount: '50.00' }], supplier: { name: 'Jindal' },
      items: [{ id: 'l1', productId: 'p1', quantity: '2', purchasePrice: '50.00', lineTotal: '118.00', taxAmount: '18.00', product }],
      returns: [{ id: 'r1', total: '59.00', subtotal: '50.00', taxTotal: '9.00', refundAmount: '59.00', refundMethod: 'CASH', items: [{ itemId: 'l1', quantity: '1', lineTotal: '59.00', taxAmount: '9.00' }] }] }],
    sales: [{ id: 's1', total: '60.00', items: [{ id: 'i1', productId: 'p1', sellingPrice: '60.00', product }] }],
    inventory: [{ productId: 'p1', quantity: '5', product }],
    inventoryActivity: [{ id: 'a1', productId: 'p1', product }],
  } as unknown as OfflineSnapshot;
  const hidden = withoutCosts(view);

  it('leaves no purchase price or purchase amount anywhere', () => {
    const text = JSON.stringify(hidden);
    for (const secret of ['purchasePrice', '118.00', '100.00', '18.00', '50.00', '59.00', '9.00', '40.00', 'refundMethod']) expect(text).not.toContain(secret);
  });
  it('keeps what is not a cost', () => {
    expect(hidden.purchases[0]).toMatchObject({ id: 'b1', supplier: { name: 'Jindal' }, items: [{ id: 'l1', quantity: '2' }], returns: [{ id: 'r1', items: [{ itemId: 'l1', quantity: '1' }] }] });
    expect(hidden.sales[0]).toMatchObject({ total: '60.00', items: [{ sellingPrice: '60.00' }] });
    expect(hidden.products[0]).toMatchObject({ name: 'Handle', sellingPrice: '60.00' });
  });
  it('takes the permission out and does not change the original', () => {
    expect(hidden.access.permissions).toEqual(['products.view']);
    expect(view.products[0]).toHaveProperty('purchasePrice', '40.00');
    expect(view.access.permissions).toContain('pricing.view');
  });
});
