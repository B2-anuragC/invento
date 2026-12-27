// Readable names for permissions, and which ones a permission needs to be
// usable. Kept free of React so the rules can be tested on their own.
import { PERMISSION_LABELS, PERMISSIONS, type Permission } from "@invento/shared";

const AREA_LABELS: Record<string, string> = {
  business: "Shop",
  pricing: "Prices",
  products: "Products",
  inventory: "Stock",
  customers: "Customers",
  suppliers: "Suppliers",
  sales: "Sales",
  purchases: "Purchases",
  reports: "Reports",
  members: "Team members",
  roles: "Roles",
  audit: "Activity log",
  files: "Photos and files",
};

const LABELS = PERMISSION_LABELS;

/** "sales.create" → "Make sales"; an unknown key is shown as it is. */
export function permissionLabel(permission: string): string {
  return LABELS[permission as Permission] ?? permission;
}

export type PermissionGroup = { area: string; label: string; permissions: Permission[] };

/** The permissions by area ("Sales", "Purchases"…), in the shared order. */
export function permissionGroups(): PermissionGroup[] {
  const groups: PermissionGroup[] = [];
  for (const permission of PERMISSIONS) {
    const area = permission.split(".")[0];
    let group = groups.find((g) => g.area === area);
    if (!group) groups.push((group = { area, label: AREA_LABELS[area] ?? area, permissions: [] }));
    group.permissions.push(permission);
  }
  return groups;
}

/**
 * What each permission needs to be usable, from what the screens load and where
 * they live: making a sale opens the Sales tab (sales.view) and loads products,
 * customers and the shop's details; a purchase loads products and suppliers;
 * purchase payments and item changes show cost prices (the server asks for
 * pricing.view too). Without these the member meets "Permission required".
 */
const DIRECT_NEEDS: Partial<Record<Permission, Permission[]>> = {
  "business.update": ["business.view"],
  "products.create": ["products.view"],
  "products.update": ["products.view"],
  "products.delete": ["products.view"],
  "inventory.adjust": ["inventory.view", "products.view"],
  "customers.create": ["customers.view"],
  "customers.update": ["customers.view"],
  "customers.delete": ["customers.view"],
  "suppliers.create": ["suppliers.view"],
  "suppliers.update": ["suppliers.view"],
  "suppliers.delete": ["suppliers.view"],
  "sales.create": ["sales.view", "products.view", "customers.view", "business.view"],
  "sales.update": ["sales.view"],
  "sales.payments": ["sales.view"],
  "sales.cancel": ["sales.view"],
  "sales.return": ["sales.view"],
  "sales.edit": ["sales.view", "products.view"],
  "purchases.create": ["purchases.view", "products.view", "suppliers.view"],
  "purchases.update": ["purchases.view"],
  "purchases.payments": ["purchases.view", "pricing.view"],
  "purchases.cancel": ["purchases.view"],
  "purchases.return": ["purchases.view"],
  "purchases.edit": ["purchases.view", "products.view", "pricing.view"],
  "members.invite": ["members.view", "roles.view"],
  "members.update": ["members.view", "roles.view"],
  "members.remove": ["members.view"],
  "roles.manage": ["roles.view"],
  "files.upload": ["files.view"],
};

/** Everything `permission` needs, directly or through what it needs. */
export function permissionNeeds(permission: Permission): Permission[] {
  const found: Permission[] = [];
  const visit = (p: Permission) => {
    for (const need of DIRECT_NEEDS[p] ?? []) {
      if (found.includes(need) || need === permission) continue;
      found.push(need);
      visit(need);
    }
  };
  visit(permission);
  return found;
}

/**
 * Ticks `permission` and, with it, what it needs that is not ticked yet.
 * `grantable` leaves out what the editor may not give (their own access).
 */
export function tickPermission(current: readonly Permission[], permission: Permission, grantable: (p: Permission) => boolean = () => true): Permission[] {
  const next = [...current];
  for (const p of [permission, ...permissionNeeds(permission)]) if (!next.includes(p) && (p === permission || grantable(p))) next.push(p);
  return next;
}

/** Ticked permissions that will not work, each with the ticked-off permissions it needs. */
export function missingNeeds(current: readonly Permission[]): { permission: Permission; needs: Permission[] }[] {
  return current
    .map((permission) => ({ permission, needs: permissionNeeds(permission).filter((need) => !current.includes(need)) }))
    .filter((item) => item.needs.length > 0);
}

/** One sentence per problem, e.g. "Make sales also needs See customers and See products." */
export function missingNeedsMessages(current: readonly Permission[]): string[] {
  return missingNeeds(current).map(({ permission, needs }) => {
    const names = needs.map(permissionLabel);
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
    return `${permissionLabel(permission)} also needs ${list}.`;
  });
}
