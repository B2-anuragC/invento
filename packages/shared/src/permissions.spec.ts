import { describe, expect, it } from 'vitest';

import { DEFAULT_ROLE_PERMISSIONS, clientRoutePermissions } from './permissions.js';

describe('default role permissions', () => {
  it('lets only owners and admins cancel bills, record returns and edit bill items', () => {
    for (const role of Object.keys(DEFAULT_ROLE_PERMISSIONS)) {
      const cancels = ['sales.cancel', 'purchases.cancel', 'sales.return', 'purchases.return', 'sales.edit', 'purchases.edit'].map((permission) => DEFAULT_ROLE_PERMISSIONS[role].includes(permission as never));
      expect(cancels, role).toEqual(['OWNER', 'ADMIN'].includes(role) ? [true, true, true, true, true, true] : [false, false, false, false, false, false]);
    }
  });
});

describe('clientRoutePermissions', () => {
  it('guards the stock adjustment screen with inventory.adjust and the tab with inventory.view', () => {
    expect(clientRoutePermissions('/inventory/adjust')).toEqual(['inventory.adjust']);
    expect(clientRoutePermissions('/inventory')).toEqual(['inventory.view']);
  });
});

import { permissionDeniedMessage } from './permissions.js';

describe('permissionDeniedMessage', () => {
  it('names the action in plain words and who can allow it', () => {
    expect(permissionDeniedMessage('customers.view')).toBe("You don't have permission to see customers. Ask the shop owner to allow it.");
    expect(permissionDeniedMessage('not.a.permission')).toBe("You don't have permission to do this. Ask the shop owner to allow it.");
  });
});
