/**
 * The browser tab title for a route on web ("Sales · Invento"), so tabs,
 * history and screen readers say which page is open.
 */
const FIXED: Record<string, string> = {
  '/': 'Overview',
  '/index': 'Overview',
  '/products': 'Catalog',
  '/sales': 'Sales',
  '/purchases': 'Purchases',
  '/people': 'People',
  '/gallery': 'Gallery',
  '/activity': 'Activity',
  '/inventory': 'Inventory',
  '/aluminium': 'Aluminium',
  '/profile': 'Your account',
  '/auth/login': 'Sign in',
  '/auth/register': 'Create your account',
  '/auth/reset-password': 'Reset password',
  '/business/setup': 'Choose your shop',
  '/sale/quick': 'New sale',
  '/sale/create': 'New sale',
  '/purchase/create': 'New purchase',
  '/product/new': 'New product',
  '/inventory/adjust': 'Adjust stock',
  '/settings/access': 'Team and roles',
  '/settings/pricing': 'Pricing & access',
  '/settings/shop': 'Shop details',
  '/settings/sync': 'Sync status',
  '/settings/google-drive': 'Google Drive',
  '/settings/delete-account': 'Delete account',
  '/guest/account': 'Move to an account',
  '/calculator/glass': 'Glass calculator',
  '/modal': 'Invento',
};

export function pageTitle(pathname: string): string {
  const path = (pathname.split(/[?#]/)[0] || '/').replace(/\/+$/, '') || '/';
  const fixed = FIXED[path];
  const [, first, second, third] = path.split('/');
  const name =
    fixed ??
    (first === 'sale' ? 'Sale' :
      first === 'purchase' ? 'Purchase' :
        first === 'product' ? 'Product' :
          first === 'people' && (second === 'customers' || second === 'suppliers')
            ? third === 'new'
              ? `New ${second === 'customers' ? 'customer' : 'supplier'}`
              : second === 'customers' ? 'Customer' : 'Supplier'
            : null);
  return name && name !== 'Invento' ? `${name} · Invento` : 'Invento';
}
