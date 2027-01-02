import { getSyncStatus, subscribeSyncStatus } from '@/services/offline-catalog';
import { HeaderIconButton, ListHeader, SearchField, StatStrip, StickyBar } from '@/components/screen-heading';
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { RefreshingNote, StickyBarList, cardCellStyle } from '@/components/listing-layout';

import { ActionButton, AppScreen } from '@/components/invento-ui';
import { appSession, fetchPurchases, type PurchaseRecord } from '@/services/api';
import { formatDateTime, formatMoney } from '@/services/format';
import { transactionSearchText, transactionTitle } from '@/services/transaction-labels';
import { countedAmount, netAmount } from '@/services/transaction-accounting';
import { returnSummary } from '@/services/bill-returns';
import { HIDDEN_COST } from '@/services/cost-visibility-core';


export default function PurchasesScreen() {
  const router = useRouter();
  const sync = useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getSyncStatus);
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [search, setSearch] = useState('');
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  // Coming back to the tab keeps the list (and its scroll) on screen while it reloads.
  const [refreshing, setRefreshing] = useState(false);
  const [pulled, setPulled] = useState(false);
  const loaded = useRef(false);
  const [error, setError] = useState('');

  useFocusEffect(
    useCallback(() => {
      const session = appSession.current;
      let active = true;

      if (!session) {
        setError('Sign in to view purchases for your business.');
        setLoading(false);
        return () => {
          active = false;
        };
      }

      if (loaded.current) setRefreshing(true); else setLoading(true);
      setError('');
      fetchPurchases(session)
        .then((data) => {
          if (!active) return;
          loaded.current = true;
          setPurchases(data);
        })
        .catch((loadError: unknown) => {
          // A failed refresh keeps the purchases already on screen.
          if (active && !loaded.current) setError(loadError instanceof Error ? loadError.message : 'Could not load purchases.');
        })
        .finally(() => {
          if (active) { setLoading(false); setRefreshing(false); setPulled(false); }
        });

      return () => {
        active = false;
        setRefreshing(false);
        setPulled(false);
      };
    // Retry intentionally recreates the focus effect to reload the current screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [retry, sync.syncing]),
  );

  const restrictedPrice = useMemo(() => purchases.some((purchase) => purchase.total == null), [purchases]);
  // Net of returns; cancelled bills count nothing.
  const totalPurchases = useMemo(() => purchases.reduce((total, purchase) => total + countedAmount(purchase), 0), [purchases]);
  const supplierCount = useMemo(() => new Set(purchases.map((purchase) => purchase.supplier?.id).filter(Boolean)).size, [purchases]);
  const hasPending = useMemo(() => purchases.some((record) => record.syncState), [purchases]);
  // Search text is built once per purchase, not on every keystroke.
  const searchable = useMemo(() => purchases.map((record) => ({ record, text: transactionSearchText({ ...record, name: record.supplier?.name }) })).sort((left, right) => right.record.purchaseDate.localeCompare(left.record.purchaseDate)), [purchases]);
  const query = search.trim().toLowerCase();
  const filteredRecords = useMemo(() => searchable.filter(({ text }) => text.includes(query)).map(({ record }) => record), [searchable, query]);

  const showRows = !loading && !error;
  return (
    <AppScreen>
      <StickyBarList
        header={<View>
          <ListHeader title="Purchases" actions={<HeaderIconButton permission="purchases.create" variant="primary" icon="add" text="Add purchase" label="Add purchase" onPress={() => router.push('/purchase/create')} />} />
          <StatStrip
            items={[
              { label: restrictedPrice ? 'Total · hidden' : hasPending ? 'Total · incl. pending' : 'Total value', value: loading || error ? '—' : restrictedPrice ? HIDDEN_COST : formatMoney(totalPurchases), tone: 'amber' },
              { label: 'Purchases', value: loading || error ? '—' : String(purchases.length), tone: 'blue' },
              { label: 'Suppliers', value: loading || error ? '—' : String(supplierCount), tone: 'blue' },
            ]}
          />
        </View>}
        bar={<StickyBar>
          <SearchField accessibilityLabel="Search purchases" value={search} onChangeText={setSearch} placeholder="Search invoice or supplier" />
        </StickyBar>}
        top={(refreshing && !pulled) || search || !showRows || !filteredRecords.length ? <View>
          <RefreshingNote visible={refreshing && !pulled} label="Updating purchases…" />
          {search ? <Text style={styles.resultCount}>Search results · {filteredRecords.length}</Text> : null}
          {loading ? (
            <View style={styles.listCard}><ActivityIndicator color="#176B50" style={styles.state} /></View>
          ) : error ? (
            <View style={[styles.listCard, { gap: 12, paddingVertical: 14 }]}><Text accessibilityRole="alert" style={styles.message}>{error}</Text><ActionButton title="Try again" variant="secondary" onPress={() => setRetry((value) => value + 1)} /></View>
          ) : !filteredRecords.length ? (
            <View style={[styles.listCard, { paddingVertical: 24, gap: 8 }]}><Text style={{ color: '#24332A', fontSize: 17, fontWeight: '700' }}>{search ? 'No matching invoices' : 'Your first purchase starts here'}</Text><Text style={styles.message}>{search ? 'Try a different invoice number or supplier name.' : 'No purchases yet. Record an invoice to replenish stock.'}</Text></View>
          ) : null}
        </View> : null}
        data={showRows ? filteredRecords : []}
        keyExtractor={(purchase) => purchase.id}
        onRefresh={() => { setPulled(true); setRetry((value) => value + 1); }}
        refreshing={pulled && refreshing}
        renderItem={(purchase, { index, count }) => {
          const title = transactionTitle('purchase', purchase);
          const supplier = purchase.supplier?.name ?? 'Supplier';
          const amount = purchase.total == null ? HIDDEN_COST : formatMoney(netAmount(purchase) ?? 0);
          const returned = returnSummary(purchase);
          return (
            <View style={cardCellStyle(index, count)}>
              <Pressable accessibilityRole="button" accessibilityLabel={`View purchase ${title}, ${supplier}, ${amount}${purchase.status === 'CANCELLED' ? ', cancelled' : ''}`} onPress={() => router.push(`/purchase/${purchase.id}`)} style={[styles.row, index === count - 1 && styles.lastRow]}>
                <View style={styles.purchaseDetails}>
                  <Text style={styles.poId}>{title}</Text>
                  <Text style={styles.supplier}>{supplier}</Text>
                  {purchase.status === 'CANCELLED' ? <Text style={styles.cancelledLabel}>Cancelled</Text> : null}
                  {returned ? <Text style={styles.returnedLabel}>{returned}</Text> : null}
                  <Text style={styles.date}>
                    {purchase.syncState ? `${purchase.syncState === 'conflict' ? 'Needs attention' : 'Pending sync'} · ` : ''}{formatDateTime(purchase.purchaseDate)}
                    {' · '}{purchase.items.length} item{purchase.items.length === 1 ? '' : 's'}
                  </Text>
                </View>
                <Text style={styles.amount}>{amount} ›</Text>
              </Pressable>
            </View>
          );
        }}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  listCard: { backgroundColor: '#FFFFFF', borderRadius: 16, paddingHorizontal: 14, borderWidth: 1, borderColor: '#E5E7EB' },
  resultCount: { color: '#737B77', fontSize: 12, fontWeight: '700', paddingBottom: 8 },
  state: { paddingVertical: 16 },
  lastRow: { borderBottomWidth: 0 },
  cancelledLabel: { color: '#A74737', fontSize: 12, fontWeight: '700', marginTop: 4 },
  returnedLabel: { color: '#9C5B12', fontSize: 12, fontWeight: '700', marginTop: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#F5F5F5',
  },
  purchaseDetails: {
    flex: 1,
    minWidth: 0,
    marginRight: 12,
  },
  poId: {
    fontSize: 14,
    fontWeight: '700',
    color: '#24332A',
  },
  supplier: {
    marginTop: 4,
    color: '#43554B',
    fontSize: 12,
  },
  date: {
    marginTop: 4,
    color: '#737B77',
    fontSize: 11,
  },
  amount: {
    fontSize: 15,
    fontWeight: '800',
    color: '#B45309',
  },
  message: {
    color: '#737B77',
    fontSize: 13,
    lineHeight: 19,
  },
});
