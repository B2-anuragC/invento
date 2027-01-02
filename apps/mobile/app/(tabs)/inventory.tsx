import { ChipRow, HeaderIconButton, ListHeader, SearchField, StatStrip, StickyBar } from '@/components/screen-heading';
import { Ionicons } from '@/components/ui/icon';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { RefreshingNote, StickyBarList, cardCellStyle } from '@/components/listing-layout';

import { ActionButton, AppScreen, formatUnitLabel } from '@/components/invento-ui';
import type { AluminiumFinishRecord } from '@invento/shared';
import { appSession, fetchFinishes, fetchInventory, fetchProducts, type InventoryRecord, type ProductRecord } from '@/services/api';
import { formatMoney, formatStock } from '@/services/format';
import { usePermissions } from '@/services/permissions';
import { stockValue } from '@/services/stock-value';
import { receiveStockNotice } from '@/services/stock-adjustment';
import { HIDDEN_COST } from '@/services/cost-visibility-core';

type StockItem = {
  id: string;
  name: string;
  quantity: number;
  /** Aluminium sections: pieces in stock and the finish. */
  /** As shown: an aluminium section in pieces and feet, a finish in kg. */
  stock: string;
  minimum: string;
  finishId: string | null;
  /** No stock record yet: opening stock was never recorded. */
  notSetUp: boolean;
  minimumStock: number;
  unit: string;
};

export default function InventoryScreen() {
  const router = useRouter();
  const { can } = usePermissions();
  const [filter, setFilter] = useState<'All' | 'Low stock' | 'Out of stock'>('All');
  const [finishes, setFinishes] = useState<AluminiumFinishRecord[]>([]);
  const [finishId, setFinishId] = useState('');
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [inventory, setInventory] = useState<Record<string, InventoryRecord>>({});
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const requestId = useRef(0);

  const loadInventory = useCallback(async () => {
    const currentRequestId = ++requestId.current;
    const session = appSession.current;
    if (!session) {
      setProducts([]);
      setInventory({});
      setError('Sign in to view inventory for your business.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const [productData, inventoryData, finishData] = await Promise.all([
        fetchProducts(session, { status: 'ACTIVE' }),
        fetchInventory(session),
        // Only for the finish filter; stock still shows without it.
        fetchFinishes(session).catch(() => []),
      ]);
      if (requestId.current !== currentRequestId) return;
      setProducts(productData);
      const active = finishData.filter((finish) => productData.some((product) => product.finishId === finish.id));
      setFinishes(active);
      setFinishId((current) => active.some((finish) => finish.id === current) ? current : '');
      setInventory(inventoryData.reduce<Record<string, InventoryRecord>>((balances, item) => {
        balances[item.productId] = item;
        return balances;
      }, {}));
    } catch (loadError: unknown) {
      if (requestId.current !== currentRequestId) return;
      setProducts([]);
      setInventory({});
      setError(loadError instanceof Error ? loadError.message : 'Could not load inventory.');
    } finally {
      if (requestId.current === currentRequestId) setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      // Back from adjusting stock: say what changed; the reload shows the new balance.
      setNotice(receiveStockNotice()?.text ?? '');
      void loadInventory();
      return () => { requestId.current += 1; };
    }, [loadInventory]),
  );

  // Sorted once per load; typing in the search only filters.
  const stockItems: StockItem[] = useMemo(() => products.map((product) => ({
    id: product.id,
    name: product.name,
    quantity: Number(inventory[product.id]?.quantity ?? 0),
    stock: formatStock(inventory[product.id]?.quantity ?? 0, product),
    minimum: formatStock(product.minimumStock, product),
    finishId: product.finishId ?? null,
    notSetUp: !inventory[product.id],
    minimumStock: Number(product.minimumStock),
    unit: product.unit,
  })).sort((left, right) => {
    const leftRisk = left.quantity <= 0 ? 0 : left.quantity < left.minimumStock ? 1 : 2;
    const rightRisk = right.quantity <= 0 ? 0 : right.quantity < right.minimumStock ? 1 : 2;
    if (leftRisk !== rightRisk) return leftRisk - rightRisk;
    return left.name.localeCompare(right.name);
  }), [products, inventory]);

  const query = search.trim().toLowerCase();
  const filteredStockItems = useMemo(() => stockItems.filter((item) => {
    if (filter === 'Low stock' && !(item.quantity > 0 && item.quantity < item.minimumStock)) return false;
    if (filter === 'Out of stock' && item.quantity > 0) return false;
    if (finishId && item.finishId !== finishId) return false;
    if (!query) return true;
    return (
      item.name.toLowerCase().includes(query) ||
      formatUnitLabel(item.unit).includes(query)
    );
  }), [stockItems, filter, finishId, query]);

  const canViewPricing = can('pricing.view');
  const value = useMemo(() => stockValue(products, Object.values(inventory), canViewPricing), [products, inventory, canViewPricing]);
  const outOfStockCount = useMemo(() => stockItems.filter((item) => item.quantity <= 0).length, [stockItems]);
  const reorderCount = useMemo(() => stockItems.filter((item) => item.quantity <= 0 || item.quantity < item.minimumStock).length, [stockItems]);

  const emptyText = !loading && !error && filteredStockItems.length === 0
    ? (search || finishId || filter !== 'All' ? 'No items match these filters.' : 'No active products yet. Add a product from your catalog to get started.')
    : '';
  return (
    <AppScreen>
      <StickyBarList
        header={<View>
          <ListHeader title="Inventory" back actions={<HeaderIconButton permission="inventory.adjust" icon="swap-vertical-outline" text="Adjust" label="Adjust stock" onPress={() => router.push('/inventory/adjust')} />} />
          {notice ? <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text> : null}
          <StatStrip
            items={[
              { label: 'Products', value: loading || error ? '—' : String(products.length) },
              { label: outOfStockCount ? `Reorder · ${outOfStockCount} out` : 'Reorder', value: loading || error ? '—' : String(reorderCount), tone: 'amber' },
              { label: 'Value at cost', value: loading || error ? '—' : value.atCost === null ? HIDDEN_COST : formatMoney(value.atCost), tone: 'blue' },
              { label: 'At selling price', value: loading || error ? '—' : formatMoney(value.atSellingPrice), tone: 'blue' },
            ]}
            note={loading || error ? null : 'Stock values are before GST.'}
          />
          <Pressable accessibilityRole="button" accessibilityLabel="Aluminium sections and kg account" onPress={() => router.push('/aluminium')} style={styles.aluminium}>
            <Ionicons name="layers-outline" size={20} color="#176B50" />
            <Text style={styles.aluminiumText}>Aluminium sections and kg account</Text>
            <Ionicons name="chevron-forward" size={18} color="#176B50" />
          </Pressable>
          {error ? (
            <View style={styles.errorState}>
              <Text style={styles.errorText}>{error}</Text>
              <ActionButton title="Retry" variant="secondary" onPress={() => void loadInventory()} />
            </View>
          ) : null}
        </View>}
        bar={<StickyBar>
          <SearchField accessibilityLabel="Search inventory" value={search} onChangeText={setSearch} placeholder="Search product or unit" />
          <ChipRow label="Filter stock" options={(['All', 'Low stock', 'Out of stock'] as const).map((value) => ({ key: value, label: value, selected: filter === value, onPress: () => setFilter(value) }))} />
          {finishes.length ? <ChipRow label="Filter by aluminium finish" options={[{ id: '', name: 'All products' }, ...finishes].map((finish) => ({ key: finish.id || 'all', label: finish.name, selected: finishId === finish.id, onPress: () => setFinishId(finish.id) }))} /> : null}
        </StickyBar>}
        // Reloading keeps the rows on screen with a small note; the spinner is only for the first load.
        top={loading && filteredStockItems.length ? <RefreshingNote visible label="Updating stock…" /> : loading || emptyText ? <View style={styles.listCard}>
          {loading ? <ActivityIndicator color="#176B50" style={styles.stateMessage} /> : null}
          {emptyText ? <Text style={styles.stateMessage}>{emptyText}</Text> : null}
        </View> : null}
        data={filteredStockItems}
        keyExtractor={(item) => item.id}
        renderItem={(item, { index, count }) => (
          <View style={cardCellStyle(index, count)}>
            <Pressable accessibilityRole="button" accessibilityLabel={`View ${item.name}`} onPress={() => router.push(`/product/${item.id}`)} style={[styles.row, index === count - 1 && styles.lastRow]}>
              <View style={{ flex: 1, marginRight: 12 }}>
                <Text style={styles.name}>{item.name}</Text>
                <Text style={styles.meta}>
                  {item.notSetUp ? 'Tap to record its opening stock' : `${item.stock} available / min ${item.minimum}`}
                </Text>
              </View>
              <View style={[styles.badge, item.notSetUp ? styles.warning : item.quantity <= 0 ? styles.danger : item.quantity < item.minimumStock ? styles.warning : styles.safe]}>
                <Text style={styles.badgeText}>
                  {item.notSetUp ? 'No opening stock' : item.quantity <= 0 ? 'Out' : item.quantity < item.minimumStock ? 'Low' : 'Healthy'}
                </Text>
              </View>
            </Pressable>
          </View>
        )}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  listCard: { backgroundColor: '#FFFFFF', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 4, borderWidth: 1, borderColor: '#E5E7EB' },
  aluminium: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: '#DFE5E1', backgroundColor: '#FFFFFF' },
  aluminiumText: { flex: 1, color: '#24332A', fontSize: 13, fontWeight: '700' },
  lastRow: { borderBottomWidth: 0 },
  notice: { backgroundColor: '#E9F9F1', color: '#0F766E', borderRadius: 10, padding: 12, fontSize: 13, lineHeight: 19, marginBottom: 8 },
  errorState: {
    gap: 10,
    marginBottom: 16,
  },
  errorText: {
    color: '#A74737',
    fontSize: 13,
  },
  stateMessage: {
    color: '#737B77',
    fontSize: 13,
    paddingVertical: 10,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F5F5F5',
  },
  name: {
    fontSize: 14,
    fontWeight: '700',
    color: '#24332A',
  },
  meta: {
    marginTop: 4,
    color: '#737B77',
    fontSize: 12,
  },
  badge: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  safe: {
    backgroundColor: '#E7F2ED',
  },
  warning: {
    backgroundColor: '#FFF4D7',
  },
  danger: {
    backgroundColor: '#FBECEA',
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#24332A',
  },
});
