import { RecordPaymentModal } from '@/components/record-payment-modal';
import { TransactionReceipt, type PaymentTarget } from '@/components/transaction-receipt';
import { savedLineKey } from '@/services/bill-lines';
import { useCallback, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { RefreshPill } from '@/components/listing-layout';

import { ActionButton, AppScreen, ListCard, formatUnitLabel } from '@/components/invento-ui';
import { ScreenHeading, screenStyles } from '@/components/screen-heading';
import { appSession, fetchPricingAccess, fetchProduct, fetchSale, type SaleRecord } from '@/services/api';
import { formatDateTime, formatMoney as money } from '@/services/format';
import { paymentMethodsSummary } from '@/services/payment-methods';
import { transactionTitle } from '@/services/transaction-labels';
import { saleGstDetails } from '@/services/gst';


export default function SaleDetailsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [sale, setSale] = useState<SaleRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  // The receipt passes the bill as it now stands, after any return made on it.
  const [paymentFor, setPaymentFor] = useState<PaymentTarget | null>(null);
  const [canRecordPayment, setCanRecordPayment] = useState(false);

  useFocusEffect(useCallback(() => {
    let active = true;
    // Coming back (after a payment or a return) refreshes the bill without blanking it.
    setLoading(true);
    setError('');
    setSale((current) => (current?.id === id ? current : null));
    const session = appSession.current;
    if (!session || !id) {
      setError('Sign in to view this sale.');
      setLoading(false);
      return;
    }
    void fetchPricingAccess(session).then((access) => { if (active) setCanRecordPayment(!!access.permissions?.includes('sales.payments')); }).catch(() => { if (active) setCanRecordPayment(false); });
    fetchSale(session, id).then(async (record) => {
      const missingIds = [...new Set(record.items.filter((item) => !item.product?.name).map((item) => item.productId))];
      const products = await Promise.all(missingIds.map(async (productId) => {
        try { return await fetchProduct(session, productId); } catch { return null; }
      }));
      const byId = new Map(products.filter((product) => product !== null).map((product) => [product.id, product]));
      if (active) setSale({ ...record, items: record.items.map((item) => ({ ...item, product: item.product?.name ? item.product : byId.get(item.productId) })) });
    })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Could not load this sale.'); })
      .finally(() => { if (active) setLoading(false); });
      return () => { active = false; };
    // Retry recreates the focus effect to reload this sale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, retry]));

  // The bill stays on screen while it refreshes; a failed refresh keeps the last copy and says so.
  if (sale && sale.id === id) {
    return <><TransactionReceipt data={{ syncState: sale.syncState, syncError: sale.syncError, referenceImage: sale.referenceImage, status: sale.status, cancelReason: sale.cancelReason, cancelledAt: sale.cancelledAt, editedAt: sale.editedAt, editReason: sale.editReason, revision: sale.revision, gst: saleGstDetails(sale), chargeGst: sale.chargeGst, id: sale.id, kind: 'sale', date: sale.saleDate, invoice: sale.invoiceNumber, documentNumber: sale.documentNumber, contact: sale.customer.name, contactPhone: sale.customer.phone, contactAddress: sale.customer.address, total: sale.total, subtotal: sale.subtotal, discountTotal: sale.discountTotal, discountPercent: sale.discountPercent, taxTotal: sale.taxTotal, amountPaid: sale.amountPaid, dueDate: sale.dueDate, payments: sale.payments, paymentMethod: sale.paymentMethod, note: sale.note, returns: sale.returns, returnedTotal: sale.returnedTotal, netTotal: sale.netTotal, items: sale.items.map((item) => ({ id: item.id, lineKey: savedLineKey('sale', item), name: item.product?.name ?? 'Product unavailable', sku: item.product?.sku, quantity: Number(item.quantity), pieceCount: item.pieceCount, returnedPieceCount: item.returnedPieceCount, gstRate: item.gstRate, taxAmount: item.taxAmount, lineTotal: item.lineTotal, discountAmount: item.discountAmount, hsnCode: item.hsnCode, label: item.optionName ?? formatUnitLabel(item.unit ?? item.product?.unit ?? 'PIECE'), unit: item.optionName ? undefined : item.unit ?? item.product?.unit ?? 'PIECE', price: item.sellingPrice == null ? undefined : Number(item.sellingPrice), returnedQuantity: item.returnedQuantity })) }} onBack={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/activity')} onNew={() => router.push('/sale/quick')} onRepeat={() => router.push(`/sale/create?saleId=${encodeURIComponent(sale.id)}`)} onPayment={sale.syncState !== 'conflict' && canRecordPayment && sale.total != null ? setPaymentFor : undefined} />{paymentFor ? <RecordPaymentModal kind="sale" id={sale.id} total={paymentFor.total} amountPaid={paymentFor.amountPaid} billDate={sale.saleDate} onClose={() => setPaymentFor(null)} onSaved={() => { setPaymentFor(null); setRetry((value) => value + 1); }} /> : null}<RefreshPill what="sale" loading={loading} error={error} onRetry={() => setRetry((value) => value + 1)} /></>;
  }

  return (
    <AppScreen>
      <ScrollView contentContainerStyle={screenStyles.content}>
        <ScreenHeading title="Sale details" subtitle={sale ? transactionTitle('sale', sale) : 'Invoice and items sold'} />
        {loading ? <ActivityIndicator color="#176B50" /> : error ? (
          <View style={styles.section}><Text accessibilityRole="alert" style={styles.error}>{error}</Text><ActionButton title="Try again" onPress={() => setRetry((value) => value + 1)} /></View>
        ) : sale ? (
          <View style={styles.section}>
            <ListCard title="Invoice summary">
              <Text style={styles.name}>{sale.customer?.name ?? 'Customer'}</Text>
              <Text style={styles.meta}>{formatDateTime(sale.saleDate)}</Text>
              <Text style={styles.meta}>Payment method · {paymentMethodsSummary(sale.payments, sale.paymentMethod)}</Text>
              {sale.note ? <Text style={styles.meta}>Note · {sale.note}</Text> : null}
            </ListCard>
            <ListCard title={`Items sold · ${sale.items.length} line items`}>
              {sale.items.map((item) => (
                <View key={item.id} style={styles.item}>
                  <View style={styles.copy}>
                    <Text style={styles.name}>{item.product?.name ?? 'Product unavailable'}</Text>
                    {item.product?.sku ? <Text style={styles.meta}>{item.product.sku}</Text> : null}
                    <Text style={styles.meta}>{Number(item.quantity).toLocaleString('en-IN', { maximumFractionDigits: 3 })} {item.product ? item.optionName ?? formatUnitLabel(item.unit ?? item.product.unit) : 'units'} × {money(Number(item.sellingPrice))}</Text>
                  </View>
                  <Text style={styles.amount}>{money(Number(item.quantity) * Number(item.sellingPrice))}</Text>
                </View>
              ))}
              <View style={styles.total}><Text style={styles.name}>Sale total</Text><Text style={styles.amount}>{money(Number(sale.total))}</Text></View>
            </ListCard>
            <ActionButton title="Repeat this sale" onPress={() => router.push(`/sale/create?saleId=${encodeURIComponent(sale.id)}`)} />
          </View>
        ) : null}
      </ScrollView>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  section: { gap: 16 },
  name: { color: '#24332A', fontSize: 15, fontWeight: '700' },
  meta: { color: '#737B77', fontSize: 12, lineHeight: 19, marginTop: 5 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#E2E2E2' },
  copy: { flex: 1, minWidth: 0 },
  amount: { color: '#176B50', fontSize: 15, fontWeight: '800' },
  total: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingTop: 20 },
  error: { color: '#A74737', fontSize: 14 },
});
