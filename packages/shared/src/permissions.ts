/** Permission identifiers are application code, never administrator-supplied capabilities. */
export const PERMISSIONS = [
  "business.view",
  "business.update",
  "pricing.manage",
  "pricing.view",
  "products.view",
  "products.create",
  "products.update",
  "products.delete",
  "inventory.view",
  "inventory.adjust",
  "customers.view",
  "customers.create",
  "customers.update",
  "customers.delete",
  "suppliers.view",
  "suppliers.create",
  "suppliers.update",
  "suppliers.delete",
  "sales.view",
  "sales.create",
  "sales.update",
  "sales.payments",
  "sales.cancel",
  "sales.return",
  "sales.edit",
  "purchases.view",
  "purchases.create",
  "purchases.update",
  "purchases.payments",
  "purchases.cancel",
  "purchases.return",
  "purchases.edit",
  "reports.view",
  "members.view",
  "members.invite",
  "members.update",
  "members.remove",
  "roles.view",
  "roles.manage",
  "audit.view",
  "files.upload",
  "files.view",
] as const;
export type Permission = (typeof PERMISSIONS)[number];
export const isPermission = (value: unknown): value is Permission =>
  typeof value === "string" &&
  (PERMISSIONS as readonly string[]).includes(value);
export const hasPermission = (
  permissions: readonly string[],
  permission: Permission,
) => permissions.includes(permission);
const reads = PERMISSIONS.filter(
  (p) =>
    p.endsWith(".view") &&
    !["roles.view", "audit.view", "pricing.view"].includes(p),
);
export const DEFAULT_ROLE_PERMISSIONS: Record<string, readonly Permission[]> = {
  OWNER: [...PERMISSIONS],
  ADMIN: [...PERMISSIONS],
  MANAGER: PERMISSIONS.filter(
    (p) =>
      !p.startsWith("roles.") &&
      !p.startsWith("members.") &&
      // Cancelling issued bills, returns and editing their items stay with owners and admins.
      !["business.update", "pricing.manage", "audit.view", "sales.cancel", "purchases.cancel", "sales.return", "purchases.return", "sales.edit", "purchases.edit"].includes(p),
  ),
  SALESPERSON: [
    "business.view",
    "products.view",
    "inventory.view",
    "customers.view",
    "customers.create",
    "customers.update",
    "sales.view",
    "sales.create",
    "files.view",
    "files.upload",
  ],
  VIEWER: reads.filter((p) => !p.startsWith("members.")),
  // Preserve the pre-RBAC MEMBER read surface; legacy purchase-price policy still applies.
  MEMBER: [...reads, "members.view", "pricing.view"],
};
export type EffectiveAccess = {
  userId: string;
  businessId: string;
  role: string;
  permissions: Permission[];
  platformAccess: boolean;
};
export type BusinessRoleRecord = {
  key: string;
  name: string;
  permissions: Permission[];
  isSystem: boolean;
};
export type MembershipRecord = {
  id: string;
  role: string;
  isActive: boolean;
  user: { id: string; name: string; email: string; isActive: boolean };
};

export function clientRoutePermissions(path: string): Permission[] {
  if (
    path.startsWith("/auth/") ||
    path === "/business/setup" ||
    path === "/index"
  )
    return [];
  if (path.includes("settings/access")) return ["members.view", "roles.view"];
  if (path.includes("settings/pricing")) return ["pricing.manage"];
  if (path.includes("settings/shop")) return ["business.update"];
  // Backups are owner-only; screens also check the role, which no permission expresses.
  if (path.includes("settings/data")) return ["business.update"];
  if (path.includes("settings/bill-scan")) return ["sales.create"];
  if (path.startsWith("/inventory/")) return ["inventory.adjust"];
  if (path.startsWith("/product/"))
    return [path.endsWith("/new") ? "products.create" : "products.view"];
  if (path.startsWith("/sale/"))
    return [
      path.endsWith("/create") || path.endsWith("/quick") || path.endsWith("/scan")
        ? "sales.create"
        : "sales.view",
    ];
  if (path.startsWith("/purchase/"))
    return [path.endsWith("/create") ? "purchases.create" : "purchases.view"];
  if (path.startsWith("/people/"))
    return [
      `${path.includes("/suppliers/") ? "suppliers" : "customers"}.${path.endsWith("/new") ? "create" : "view"}` as Permission,
    ];
  const tab = path.split("/").filter(Boolean).pop();
  return (
    (
      {
        products: ["products.view"],
        sales: ["sales.view"],
        purchases: ["purchases.view"],
        people: ["customers.view", "suppliers.view"],
        inventory: ["inventory.view"],
        aluminium: ["inventory.view"],
        activity: ["sales.view", "purchases.view"],
      } as Record<string, Permission[]>
    )[tab || ""] ?? (path === "/" ? ["reports.view"] : [])
  );
}

/** Each permission as the action it allows, in plain words ("view customers"). */
/** A readable name for each permission, as the role editor shows it. */
export const PERMISSION_LABELS: Record<Permission, string> = {
  "business.view": "See shop details",
  "business.update": "Change shop settings",
  "pricing.manage": "Change price settings",
  "pricing.view": "See purchase prices",
  "products.view": "See products",
  "products.create": "Add products",
  "products.update": "Edit products",
  "products.delete": "Remove products",
  "inventory.view": "See stock",
  "inventory.adjust": "Adjust stock",
  "customers.view": "See customers",
  "customers.create": "Add customers",
  "customers.update": "Edit customers",
  "customers.delete": "Remove customers",
  "suppliers.view": "See suppliers",
  "suppliers.create": "Add suppliers",
  "suppliers.update": "Edit suppliers",
  "suppliers.delete": "Remove suppliers",
  "sales.view": "See sales",
  "sales.create": "Make sales",
  "sales.update": "Edit sale details (date, reference, note)",
  "sales.payments": "Record sale payments",
  "sales.cancel": "Cancel sales",
  "sales.return": "Record sale returns",
  "sales.edit": "Change items on a sale",
  "purchases.view": "See purchases",
  "purchases.create": "Record purchases",
  "purchases.update": "Edit purchase details (date, reference, note)",
  "purchases.payments": "Record purchase payments",
  "purchases.cancel": "Cancel purchases",
  "purchases.return": "Record purchase returns",
  "purchases.edit": "Change items on a purchase",
  "reports.view": "See the dashboard and reports",
  "members.view": "See team members",
  "members.invite": "Add team members",
  "members.update": "Change members' roles",
  "members.remove": "Deactivate team members",
  "roles.view": "See roles",
  "roles.manage": "Create and change roles",
  "audit.view": "See the activity log",
  "files.upload": "Upload photos and files",
  "files.view": "See photos and files",
};

/** The same names as an action ("see customers"), for "You don't have permission to …". */
export const PERMISSION_ACTIONS = Object.fromEntries(
  Object.entries(PERMISSION_LABELS).map(([permission, label]) => [permission, label.charAt(0).toLowerCase() + label.slice(1)]),
) as Record<Permission, string>;

/** A refusal people can act on: what they cannot do, and who can allow it. */
export function permissionDeniedMessage(permission: string): string {
  const action = isPermission(permission) ? PERMISSION_ACTIONS[permission] : "do this";
  return `You don't have permission to ${action}. Ask the shop owner to allow it.`;
}
