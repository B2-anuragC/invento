import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SearchField } from '@/components/screen-heading';
import { Ionicons } from '@/components/ui/icon';
import { appSession, fetchCustomers, fetchSuppliers, type CustomerRecord, type SupplierRecord } from '@/services/api';
import { usePermissions } from '@/services/permissions';
import { contactsWithoutNumber, whatsappContacts, type WhatsappContact } from '@/services/whatsapp-contacts';

type Props = { visible: boolean; fileName: string; onPick: (contact: WhatsappContact) => void; onClose: () => void };

/** Pick a customer or supplier to send a file to on WhatsApp. */
export function WhatsappContactPicker({ visible, ...props }: Props) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={props.onClose} statusBarTranslucent>
      {/* Mounted only while open, so each opening loads the latest contacts. */}
      {visible ? <PickerBody {...props} /> : null}
    </Modal>
  );
}

function PickerBody({ fileName, onPick, onClose }: Omit<Props, 'visible'>) {
  const insets = useSafeAreaInsets();
  const { can } = usePermissions();
  const [session] = useState(() => appSession.current);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [loading, setLoading] = useState(!!session);
  const error = session ? '' : 'Sign in to see your customers and suppliers.';
  const [query, setQuery] = useState('');
  const canCustomers = can('customers.view');
  const canSuppliers = can('suppliers.view');

  useEffect(() => {
    if (!session) return;
    let active = true;
    void Promise.all([
      canCustomers ? fetchCustomers(session).catch(() => [] as CustomerRecord[]) : Promise.resolve([] as CustomerRecord[]),
      canSuppliers ? fetchSuppliers(session).catch(() => [] as SupplierRecord[]) : Promise.resolve([] as SupplierRecord[]),
    ]).then(([nextCustomers, nextSuppliers]) => {
      if (!active) return;
      setCustomers(nextCustomers); setSuppliers(nextSuppliers);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [session, canCustomers, canSuppliers]);

  const people = useMemo(() => whatsappContacts(customers, suppliers, query), [customers, suppliers, query]);
  const missing = useMemo(() => contactsWithoutNumber(customers, suppliers), [customers, suppliers]);

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 8, paddingBottom: insets.bottom }]}>
        <View style={styles.header}>
          <View style={styles.fill}>
            <Text accessibilityRole="header" style={styles.title}>Send on WhatsApp</Text>
            <Text style={styles.meta} numberOfLines={1}>{fileName}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.close}><Ionicons name="close" size={24} color="#24332A" /></Pressable>
        </View>
        <View style={styles.search}><SearchField value={query} onChangeText={setQuery} placeholder="Search customers and suppliers" accessibilityLabel="Search customers and suppliers" /></View>
        {!canCustomers && !canSuppliers ? <Text style={styles.empty}>Your role cannot see customers or suppliers.</Text> : null}
        {error ? <Text accessibilityRole="alert" style={styles.empty}>{error}</Text> : null}
        {loading ? <ActivityIndicator style={styles.loading} color="#176B50" /> : (
          <FlatList
            data={people}
            keyExtractor={(contact) => contact.key}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <Pressable accessibilityRole="button" accessibilityLabel={`Send to ${item.name}, ${item.detail}, ${item.phone}`} onPress={() => onPick(item)} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                <View style={[styles.avatar, item.kind === 'supplier' && styles.supplier]}><Text style={styles.initial}>{item.name.trim().charAt(0).toUpperCase() || '?'}</Text></View>
                <View style={styles.fill}>
                  <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
                  <Text style={styles.meta} numberOfLines={1}>{item.detail} · {item.phone}</Text>
                </View>
                <Ionicons name="logo-whatsapp" size={22} color="#1FA855" />
              </Pressable>
            )}
            ListEmptyComponent={!error && (canCustomers || canSuppliers) ? <Text style={styles.empty}>{query ? 'No one matches that search.' : 'No customers or suppliers with a phone number yet.'}</Text> : undefined}
            ListFooterComponent={missing > 0 && !query ? <Text style={styles.footer}>{missing} contact{missing === 1 ? ' has' : 's have'} no usable phone number and {missing === 1 ? 'is' : 'are'} not listed.</Text> : undefined}
          />
        )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#FFFFFF' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 8 },
  fill: { flex: 1, minWidth: 0 },
  title: { fontSize: 20, fontWeight: '700', color: '#111827' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  search: { padding: 16, paddingBottom: 8 },
  loading: { marginTop: 32 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 60, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#E2E2E2' },
  pressed: { backgroundColor: '#F3F6F4' },
  avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#EDF4F0', alignItems: 'center', justifyContent: 'center' },
  supplier: { backgroundColor: '#FFF3E0' },
  initial: { fontWeight: '700', color: '#176B50' },
  name: { fontSize: 15, fontWeight: '600', color: '#111827' },
  meta: { fontSize: 12, color: '#6B7280' },
  empty: { color: '#6B7280', textAlign: 'center', padding: 24 },
  footer: { color: '#6B7280', fontSize: 12, textAlign: 'center', padding: 16 },
});
