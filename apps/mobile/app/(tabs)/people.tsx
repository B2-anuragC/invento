import { usePermissions } from '@/services/permissions';
import { ListingRow, ListingViewButton, StickyBarList, useListingGrid, type ListingView } from '@/components/listing-layout';
import { chunkRows } from '@/services/list-rows';
import { matchesContactSearch } from '@/services/search-helpers';
import { ChipRow, HeaderIconButton, ListHeader, SearchField, StickyBar } from '@/components/screen-heading';
import { ProductPhoto, ProductThumbnail, type ProductPhotoValue } from '@/components/product-photo';
import { billableProducts } from '@/services/aluminium';
import { SupplierCatalogFields } from '@/components/supplier-catalog-fields';
import { useCallback, useMemo, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppScreen, appColors } from '@/components/invento-ui';
import {
  appSession, fetchProducts, type ProductRecord,
  createCustomer,
  createSupplier,
  fetchCustomers,
  fetchSuppliers,
  type CustomerRecord,
  type SupplierRecord,
} from '@/services/api';
import { gstinError, gstinInput, phoneError } from '@/services/contact-validation';

type PersonFilter = 'All' | 'Customers' | 'Suppliers';
type ContactKind = 'customer' | 'supplier';
type ContactFields = { name: string; contactName: string; phone: string; email: string; address: string; gstin: string };
type PersonItem = { imageThumbnail?: string | null; id: string; name: string; phone?: string | null; contactName?: string | null; kind: ContactKind };
type DirectoryEntry =
  | { type: 'heading'; key: string; kind: ContactKind }
  | { type: 'empty'; key: string; kind: ContactKind }
  | { type: 'row'; key: string; items: PersonItem[] };
const emptyContact: ContactFields = { name: '', contactName: '', phone: '', email: '', address: '', gstin: '' };

export default function PeopleDirectoryScreen() {
  const router = useRouter();
  const { can } = usePermissions();
  const insets = useSafeAreaInsets();
  const [listingView, setListingView] = useState<ListingView>('list');
  const isGrid = listingView === 'grid';
  const [filter, setFilter] = useState<PersonFilter>('All');
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [catalogProducts, setCatalogProducts] = useState<ProductRecord[]>([]);
  const [supplierCategories, setSupplierCategories] = useState<string[]>([]);
  const [supplierProductIds, setSupplierProductIds] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [modalVisible, setModalVisible] = useState(false);
  const [contactKind, setContactKind] = useState<ContactKind>('customer');
  const [photo, setPhoto] = useState<ProductPhotoValue>({ imageOriginal: null, imageThumbnail: null });
  const [photoBusy, setPhotoBusy] = useState(false);
  const [contact, setContact] = useState<ContactFields>(emptyContact);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadDirectory = useCallback(() => {
    const session = appSession.current;
    if (!session) {
      setError('Sign in to view business contacts.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    Promise.all([can('customers.view') ? fetchCustomers(session) : [], can('suppliers.view') ? fetchSuppliers(session) : [], can('products.view') ? fetchProducts(session) : []])
      .then(([customerData, supplierData, productData]) => {
        setCatalogProducts(productData);
        setCustomers(customerData);
        setSuppliers(supplierData);
      })
      .catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : 'Could not load people.'))
      .finally(() => setLoading(false));
  }, [can]);
  useFocusEffect(useCallback(() => { loadDirectory(); }, [loadDirectory]));

  // "98765 43210" or "+91 98765…" finds a contact saved as 9876543210.
  const people: PersonItem[] = useMemo(() => [
    // The built-in walk-in customer is not a contact to manage.
    ...(filter !== 'Suppliers' ? customers.filter((item) => !item.isWalkIn).map((item) => ({ ...item, kind: 'customer' as const })) : []),
    ...(filter !== 'Customers' ? suppliers.map((item) => ({ ...item, kind: 'supplier' as const })) : []),
  ].filter((item) => matchesContactSearch(search, `${item.name} ${item.contactName ?? ''}`, item.phone))
    .sort((left, right) => left.name.localeCompare(right.name)), [customers, suppliers, filter, search]);

  const grid = useListingGrid(listingView);
  const entries = useMemo(() => {
    const list: DirectoryEntry[] = [];
    for (const kind of ['customer', 'supplier'] as const) {
      if (filter === (kind === 'customer' ? 'Suppliers' : 'Customers')) continue;
      const items = people.filter((item) => item.kind === kind);
      list.push({ type: 'heading', key: `heading-${kind}`, kind });
      // An empty group says so, in "All" too, so a heading never stands alone.
      if (!loading && items.length === 0) list.push({ type: 'empty', key: `empty-${kind}`, kind });
      chunkRows(items, grid.columns).forEach((row) => list.push({ type: 'row', key: `${kind}-${row.map((item) => item.id).join('|')}`, items: row }));
    }
    return list;
  }, [people, filter, loading, grid.columns]);

  const saveContact = async () => {
    const session = appSession.current;
    if (!session || !contact.name.trim() || saving || photoBusy) return;
    const invalidPhone = phoneError(contact.phone);
    if (invalidPhone) { setError(invalidPhone); return; }
    const invalidGstin = gstinError(contact.gstin);
    if (invalidGstin) { setError(invalidGstin); return; }
    setSaving(true);
    setError('');
    try {
      const input = {
        name: contact.name.trim(),
        contactName: contact.contactName.trim(),
        phone: contact.phone.trim(),
        email: contact.email.trim(),
        address: contact.address.trim(),
        gstin: gstinInput(contact.gstin),
      };
      if (contactKind === 'customer') await createCustomer(session, { ...input, ...photo });
      else await createSupplier(session, { ...input, categories: supplierCategories, productIds: supplierProductIds });
      setContact(emptyContact);
      setModalVisible(false);
      loadDirectory();
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : `Could not save ${contactKind}.`);
    } finally {
      setSaving(false);
    }
  };

  const openCreate = (kind?: ContactKind) => {
    setSupplierCategories([]); setSupplierProductIds([]);
    setPhoto({ imageOriginal: null, imageThumbnail: null });
    setContact(emptyContact);
    setError('');
    const next = kind ?? (filter === 'Suppliers' ? 'supplier' : 'customer');
    if (!can(next === 'supplier' ? 'suppliers.create' : 'customers.create')) return;
    setContactKind(next);
    setModalVisible(true);
  };

  return (
    <AppScreen>
      <StickyBarList
        header={<ListHeader title="People" actions={<>
          <ListingViewButton value={listingView} onChange={setListingView} />
          {can('customers.create') || can('suppliers.create') ? <HeaderIconButton variant="primary" icon="add" text="Add" label="Add person" onPress={() => openCreate()} /> : null}
        </>} />}
        bar={<StickyBar>
          <SearchField accessibilityLabel="Search by name or phone" value={search} onChangeText={setSearch} placeholder="Search by name or phone" />
          <ChipRow label="Show" options={(['All', 'Customers', 'Suppliers'] as PersonFilter[]).map((value) => ({ key: value, label: value, selected: filter === value, onPress: () => setFilter(value) }))} />
        </StickyBar>}
        onContentWidth={grid.onContentWidth}
        data={entries}
        keyExtractor={(entry) => entry.key}
        renderItem={(entry) => {
          if (entry.type === 'heading') {
            const permission = entry.kind === 'customer' ? 'customers.create' : 'suppliers.create';
            return <View style={[styles.groupHeading, styles.group]}>
              <Text accessibilityRole="header" style={styles.groupTitle}>{entry.kind === 'customer' ? 'Customers' : 'Suppliers'}</Text>
              {can(permission) ? <Pressable accessibilityRole="button" onPress={() => openCreate(entry.kind)} style={styles.addButton}><Text style={styles.addLink}>+ Add {entry.kind}</Text></Pressable> : null}
            </View>;
          }
          if (entry.type === 'empty') return <Text style={styles.emptyGroup}>{search.trim() ? `No ${entry.kind === 'customer' ? 'customers' : 'suppliers'} match your search.` : entry.kind === 'customer' ? 'No customers yet. Walk-in sales need none; add regular buyers to track what they owe.' : 'No suppliers yet. Add the people you buy stock from.'}</Text>;
          return <ListingRow cardWidth={grid.cardWidth}>{entry.items.map((item) => (
            <Pressable key={`${item.kind}-${item.id}`} accessibilityRole="button" accessibilityLabel={`${item.name}, ${item.kind}${item.phone ? `, ${item.phone}` : ''}`} onPress={() => router.push(item.kind === 'customer' ? `/people/customers/${item.id}` : `/people/suppliers/${item.id}`)} style={[styles.personCard, isGrid && styles.gridCard]}>
              {item.kind === 'customer'
                ? <View style={[styles.avatar, isGrid && styles.gridAvatar]}>{item.imageThumbnail ? <ProductThumbnail uri={item.imageThumbnail} size={44} /> : <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.avatarText}>♙</Text>}</View>
                : <View style={[styles.avatar, styles.supplierAvatar, isGrid && styles.gridAvatar]}><Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.avatarText, styles.supplierAvatarText]}>▰</Text></View>}
              <View style={[styles.personCopy, isGrid && styles.gridCopy]}>
                <Text numberOfLines={isGrid ? 2 : 1} style={[styles.personName, isGrid && styles.gridName]}>{item.name}</Text>
                <Text numberOfLines={1} style={styles.personMeta}>{item.phone || item.contactName || (item.kind === 'customer' ? 'Customer contact' : 'Supplier contact')}</Text>
              </View>
              {!isGrid ? <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.chevron}>›</Text> : null}
            </Pressable>
          ))}</ListingRow>;
        }}
        footer={<View>
          {loading ? <ActivityIndicator color={appColors.primary} style={styles.loading} /> : null}
          {error && !modalVisible ? <Text style={styles.error}>{error}</Text> : null}
          {!loading && !error && people.length === 0 ? (
            <Text style={styles.empty}>{search ? 'No people match your search.' : 'Add a customer or supplier to get started.'}</Text>
          ) : null}
        </View>}
      />
      <Modal visible={modalVisible} transparent animationType="slide" onRequestClose={() => setModalVisible(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalBackdrop}>
          <ScrollView style={styles.modalScroll} contentContainerStyle={[styles.modalCard, { paddingBottom: 20 + insets.bottom }]} keyboardShouldPersistTaps="handled">
            <View style={styles.modalHeading}>
              <Text style={styles.modalTitle}>Add {contactKind}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setModalVisible(false)}><Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.close}>×</Text></Pressable>
            </View>
            <View style={styles.kindChoices}>
              {(['customer', 'supplier'] as ContactKind[]).map((value) => (
                <Pressable key={value} onPress={() => setContactKind(value)} style={[styles.kindChoice, contactKind === value && styles.kindChoiceSelected]}>
                  <Text style={[styles.kindChoiceText, contactKind === value && styles.kindChoiceTextSelected]}>{value === 'customer' ? 'Customer' : 'Supplier'}</Text>
                </Pressable>
              ))}
            </View>
            {contactKind === 'customer' ? <ProductPhoto kind="customer" value={photo} onChange={setPhoto} onBusy={setPhotoBusy} disabled={saving} /> : null}
            {([
              ['name', 'Business name *'],
              ['contactName', 'Contact person'],
              ['phone', 'Phone'],
              ['email', 'Email'],
              ['address', 'Address'],
              ['gstin', 'GSTIN (optional)'],
            ] as const).map(([key, label]) => (
              <TextInput
                key={key}
                accessibilityLabel={label}
                value={contact[key]}
                onChangeText={(value) => setContact((current) => ({ ...current, [key]: value }))}
                placeholder={label}
                placeholderTextColor="#7A817E"
                autoCapitalize={key === 'email' ? 'none' : key === 'gstin' ? 'characters' : 'words'}
                keyboardType={key === 'phone' ? 'phone-pad' : key === 'email' ? 'email-address' : 'default'}
                style={styles.modalInput}
              />
            ))}
            {contactKind === 'supplier' ? <SupplierCatalogFields products={billableProducts(catalogProducts)} categories={supplierCategories} productIds={supplierProductIds} onChange={(categories, productIds) => { setSupplierCategories(categories); setSupplierProductIds(productIds); }} /> : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Pressable disabled={!contact.name.trim() || saving || photoBusy} onPress={() => void saveContact()} style={[styles.saveButton, (!contact.name.trim() || saving) && styles.disabled]}>
              <Text style={styles.saveButtonText}>{saving ? 'Saving…' : `Add ${contactKind}`}</Text>
            </Pressable>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  gridCard: { flex: 1, flexDirection: 'column', alignItems: 'center', padding: 10, borderRadius: 12 },
  gridAvatar: { width: 44, height: 44 },
  gridCopy: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', width: '100%' },
  gridName: { fontSize: 13, lineHeight: 17 },

  group: { marginTop: 6 },
  groupHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  groupTitle: { color: '#24332A', fontSize: 18, fontWeight: '800' },
  addLink: { color: '#176B50', fontSize: 12, fontWeight: '700' },
  addButton: { minHeight: 44, justifyContent: 'center' },
  personCard: { minHeight: 74, flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 14, paddingHorizontal: 13, paddingVertical: 11, marginBottom: 10 },
  avatar: { width: 42, height: 42, borderRadius: 12, backgroundColor: '#E7F2ED', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#176B50', fontSize: 21 },
  supplierAvatar: { backgroundColor: '#EDF2EF' },
  supplierAvatarText: { color: '#40584B' },
  personCopy: { flex: 1, minWidth: 0 },
  personName: { color: '#24332A', fontSize: 14, fontWeight: '800' },
  personMeta: { color: '#737B77', fontSize: 11, marginTop: 4 },
  chevron: { color: '#176B50', fontSize: 26 },
  loading: { marginVertical: 20 },
  emptyGroup: { color: '#737B77', fontSize: 12, padding: 15, backgroundColor: '#FFFFFF', borderRadius: 12, marginBottom: 8 },
  empty: { color: '#737B77', textAlign: 'center', marginTop: 12, padding: 18, backgroundColor: '#FFFFFF', borderRadius: 12, fontSize: 12 },
  error: { color: '#A74737', backgroundColor: '#FBECEA', padding: 12, borderRadius: 11, fontSize: 12 },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(20, 31, 25, 0.38)' },
  modalScroll: { maxHeight: '90%', width: '100%', maxWidth: 680, alignSelf: 'center', flexGrow: 0, borderTopLeftRadius: 20, borderTopRightRadius: 20, backgroundColor: '#F5F5F5' },
  modalCard: { backgroundColor: '#F5F5F5', padding: 20, paddingBottom: 30, borderTopLeftRadius: 20, borderTopRightRadius: 20, gap: 10 },
  modalHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  modalTitle: { color: '#24332A', fontSize: 20, fontWeight: '800', textTransform: 'capitalize' },
  close: { color: '#66716B', fontSize: 28, lineHeight: 30 },
  kindChoices: { flexDirection: 'row', gap: 8, marginBottom: 3 },
  kindChoice: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: '#E1E1E1', backgroundColor: '#FFFFFF' },
  kindChoiceSelected: { backgroundColor: '#176B50', borderColor: '#176B50' },
  kindChoiceText: { color: '#737B77', fontSize: 12, fontWeight: '600' },
  kindChoiceTextSelected: { color: '#FFFFFF' },
  modalInput: { minHeight: 47, borderRadius: 11, borderWidth: 1, borderColor: '#E1E1E1', backgroundColor: '#FFFFFF', paddingHorizontal: 13, color: '#24332A', fontSize: 13 },
  saveButton: { minHeight: 50, borderRadius: 12, backgroundColor: '#176B50', alignItems: 'center', justifyContent: 'center', marginTop: 3 },
  saveButtonText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  disabled: { opacity: 0.5 },
});
