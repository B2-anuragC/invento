import { usePermissions } from '@/services/permissions';
import { paymentBalance, isOverdue, countedAmount, netAmount } from '@/services/transaction-accounting';
import { returnSummary } from '@/services/bill-returns';
import { pendingPaymentsCard } from '@/services/pending-payments';
import { getSyncStatus, subscribeSyncStatus } from '@/services/offline-catalog';
import { ChipRow, HeaderIconButton, ListHeader, SearchField, StatStrip, StickyBar } from '@/components/screen-heading';
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useFocusEffect, useRouter, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { RefreshingNote, StickyBarList, cardCellStyle } from '@/components/listing-layout';

import { ActionButton, AppScreen } from '@/components/invento-ui';
import { appSession, fetchSales, type SaleRecord } from '@/services/api';
import { isDeviceOnly } from '@/services/runtime-mode';
import { loadBillScanSettings, scansOnDevice } from '@/services/bill-scan-settings';
import { formatDateTime, formatMoney } from '@/services/format';
import { transactionSearchText, transactionTitle } from '@/services/transaction-labels';


export default function SalesScreen() {
  const router = useRouter();
  const { can } = usePermissions();
  const params = useLocalSearchParams<{ payment?: string }>();
  // Read again on focus, so turning on scanning in Profile shows the button straight away.
  const [phoneScans, setPhoneScans] = useState(false);
  useFocusEffect(useCallback(() => { void loadBillScanSettings().then((settings) => setPhoneScans(scansOnDevice(settings))).catch(() => undefined); }, []));
  // The filter lives in the address, so "Payments to collect" on Overview always opens it switched on.
  const pendingOnly = params.payment === 'pending';
  const sync = useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getSyncStatus);
  const [sales, setSales] = useState<SaleRecord[]>([]);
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
        setError('Sign in to view sales for your business.');
        setLoading(false);
        return () => {
          active = false;
        };
      }

      if (loaded.current) setRefreshing(true); else setLoading(true);
      setError('');
      fetchSales(session)
        .then((data) => {
          if (!active) return;
          loaded.current = true;
          setSales(data);
        })
        .catch((loadError: unknown) => {
          // A failed refresh keeps the sales already on screen.
          if (active && !loaded.current) setError(loadError instanceof Error ? loadError.message : 'Could not load sales.');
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

  // Net of returns; cancelled bills count nothing.
  const totalSales = useMemo(() => sales.reduce((total, sale) => total + countedAmount(sale), 0), [sales]);

  const pendingCard = useMemo(() => pendingPaymentsCard(sales, { ready: !loading && !error, filterOn: pendingOnly }), [sales, loading, error, pendingOnly]);
  // Search text is built once per sale, not on every keystroke.
  const searchable = useMemo(() => sales.map((record) => ({ record, text: transactionSearchText({ ...record, name: record.customer?.name }) })).sort((left, right) => right.record.saleDate.localeCompare(left.record.saleDate)), [sales]);
  const query = search.trim().toLowerCase();
  const filteredRecords = useMemo(() => searchable.filter(({ record, text }) => (!pendingOnly || (paymentBalance(record) ?? 0) > 0) && text.includes(query)).map(({ record }) => record), [searchable, pendingOnly, query]);
  const hasPending = useMemo(() => sales.some((record) => record.syncState), [sales]);

  const showRows = !loading && !error;
  return (
    <AppScreen>
      <StickyBarList
        header={<View>
          <ListHeader title="Sales" actions={<>
            {/* A device-only shop can scan only when this phone reads bills itself (Profile → Bill scan). */}
            {!isDeviceOnly(appSession.current) || phoneScans ? <HeaderIconButton permission="sales.create" icon="camera-outline" text="Scan bill" label="Scan a handwritten bill" onPress={() => router.push('/sale/scan')} /> : null}
            <HeaderIconButton permission="sales.create" variant="primary" icon="add" text="New sale" label="New sale" onPress={() => router.push('/sale/quick')} />
          </>} />
          <StatStrip
            items={[
              { label: hasPending ? 'Total · incl. pending' : 'Total value', value: loading || error ? '—' : formatMoney(totalSales) },
              { label: 'Sales', value: loading || error ? '—' : String(sales.length), tone: 'blue' },
              { label: 'To collect', value: pendingCard.amount, tone: 'amber' },
            ]}
            note={[pendingCard.detail, pendingCard.note].filter(Boolean).join(' · ')}
          />
        </View>}
        bar={<StickyBar>
          <SearchField accessibilityLabel="Search sales" value={search} onChangeText={setSearch} placeholder="Search invoice or customer" />
          {pendingCard.showFilter ? <ChipRow label="Filter sales" options={[
            { key: 'all', label: 'All sales', selected: !pendingOnly, onPress: () => router.setParams({ payment: 'all' }) },
            { key: 'pending', label: pendingCard.chipLabel, accessibilityLabel: `${pendingCard.filterLabel}. ${pendingCard.accessibilityLabel}`, selected: pendingOnly, onPress: () => router.setParams({ payment: pendingOnly ? 'all' : 'pending' }) },
          ]} /> : null}
        </StickyBar>}
        top={(refreshing && !pulled) || search || !showRows || !filteredRecords.length ? <View>
          <RefreshingNote visible={refreshing && !pulled} label="Updating sales…" />
          {search ? <Text style={styles.resultCount}>Search results · {filteredRecords.length}</Text> : null}
          {loading ? (
            <View style={styles.listCard}><ActivityIndicator color="#176B50" style={styles.state} /></View>
          ) : error ? (
            <View style={[styles.listCard, { gap: 12, paddingVertical: 14 }]}><Text accessibilityRole="alert" style={styles.message}>{error}</Text><ActionButton title="Try again" variant="secondary" onPress={() => setRetry((value) => value + 1)} /></View>
          ) : !filteredRecords.length ? (
            <View style={[styles.listCard, { paddingVertical: 24, gap: 8 }]}><Text style={{ color: '#24332A', fontSize: 17, fontWeight: '700' }}>{search ? 'No matching invoices' : 'Your first sale starts here'}</Text><Text style={styles.message}>{search ? 'Try a different invoice number or customer name.' : 'No sales yet. Record your first sale to see it here.'}</Text></View>
          ) : null}
        </View> : null}
        data={showRows ? filteredRecords : []}
        keyExtractor={(sale) => sale.id}
        onRefresh={() => { setPulled(true); setRetry((value) => value + 1); }}
        refreshing={pulled && refreshing}
        renderItem={(sale, { index, count }) => {
          const balance = paymentBalance(sale) ?? 0;
          const returned = returnSummary(sale);
          const title = transactionTitle('sale', sale);
          const customer = sale.customer?.name ?? 'Customer';
          const amount = formatMoney(netAmount(sale) ?? 0);
          return (
            <View style={cardCellStyle(index, count)}>
              <View style={[styles.row, index === count - 1 && styles.lastRow]}>
                <View style={styles.saleDetails}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`View sale ${title}, ${customer}, ${amount}${sale.status === 'CANCELLED' ? ', cancelled' : ''}`} onPress={() => router.push(`/sale/${sale.id}`)} style={styles.viewButton}><Text style={styles.saleId}>{title}</Text><Text style={styles.repeatText}>View details ›</Text></Pressable>
                  <Text style={styles.customer}>{customer}</Text>
                  {sale.status === 'CANCELLED' ? <Text style={styles.cancelledLabel}>Cancelled</Text> : null}
                  {returned ? <Text style={styles.returnedLabel}>{returned}</Text> : null}
                  {sale.syncState ? <Text style={styles.repeatText}>{sale.syncState === 'conflict' ? 'Needs attention · Saved on device' : 'Pending sync · Saved on device'}</Text> : null}
                  {balance > 0 ? <Text style={styles.pendingLabel}>To collect {formatMoney(balance)}{isOverdue(sale) ? ' · Overdue' : ''}{sale.syncState ? ' · Pending confirmation' : ''}</Text> : null}
                  <Text style={styles.time}>
                    {formatDateTime(sale.saleDate)}
                    {' · '}{sale.items.length} item{sale.items.length === 1 ? '' : 's'}
                  </Text>
                  {can('sales.create') ? <Pressable accessibilityRole="button" accessibilityLabel={`Repeat sale ${title} for ${customer}`} onPress={() => router.push(`/sale/create?saleId=${encodeURIComponent(sale.id)}`)} hitSlop={{ top: 8, bottom: 8 }} style={styles.repeatButton}>
                    <Text style={styles.repeatText}>Repeat sale</Text>
                  </Pressable> : null}
                </View>
                <Text style={styles.amount}>{amount}</Text>
              </View>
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
  viewButton: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  pendingLabel: { color: '#795A24', fontSize: 12, fontWeight: '700', marginTop: 4 },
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
  saleDetails: {
    flex: 1,
    minWidth: 0,
    marginRight: 12,
  },
  saleId: {
    fontSize: 14,
    fontWeight: '700',
    color: '#24332A',
  },
  customer: {
    marginTop: 4,
    color: '#43554B',
    fontSize: 12,
  },
  time: {
    marginTop: 4,
    color: '#737B77',
    fontSize: 11,
  },
  amount: {
    fontSize: 15,
    fontWeight: '800',
    color: '#176B50',
  },
  repeatButton: {
    alignSelf: 'flex-start',
    marginTop: 7,
    backgroundColor: '#E8F2EC',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  repeatText: {
    color: '#176B50',
    fontSize: 10,
    fontWeight: '800',
  },
  message: {
    color: '#737B77',
    fontSize: 13,
    lineHeight: 19,
  },
});
