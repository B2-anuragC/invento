import { isAluminiumSection, isFinishStock } from '@invento/shared';

import type { ProductRecord, SupplierRecord } from './api';

type Offered = Pick<ProductRecord, 'id' | 'category'> & { finishId?: string | null; section?: string | null };
/** True when the supplier sells a product: on its list, in its categories, or it has no list. A supplier given a section (among `all`) offers its finish. */
export function supplierOffersProduct(supplier: Pick<SupplierRecord, 'categories' | 'productIds'> | undefined, product: Offered, all: readonly Offered[] = []) {
  if (!supplier) return false;
  if (!supplier.categories?.length && !supplier.productIds?.length) return true;
  if (isFinishStock(product) && all.some((entry) => isAluminiumSection(entry) && entry.finishId === product.finishId && supplier.productIds?.includes(entry.id))) return true;
  return Boolean(supplier.productIds?.includes(product.id) || (product.category && supplier.categories?.includes(product.category)));
}
