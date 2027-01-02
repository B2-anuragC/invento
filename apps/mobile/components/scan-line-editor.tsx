import { ActionButton, formatUnitLabel } from '@/components/invento-ui';
import { FormError } from '@/components/form-error';
import { Ionicons } from '@/components/ui/icon';
import { appSession, createProduct, recordOpeningStock, type ProductRecord } from '@/services/api';
import { SectionRow } from '@/components/section-fields';
import { productChoices, reviewLineError, suggestSku, type ReviewLine } from '@/services/bill-scan';
import { formatMoney } from '@/services/format';
import { piecesPerUnitError } from '@/services/form-blockers';
import { openingStockError } from '@/services/new-product';
import { isAluminiumSection, sellingUnitChoices } from '@invento/shared';
import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

const SKU = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PRICE = /^\d{1,10}(?:\.\d{1,2})?$/;
const QUANTITY = /^\d{1,9}(?:\.\d{1,3})?$/;

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <Text accessibilityRole="header" style={styles.title}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.closeButton}><Ionicons name="close" size={22} color="#243B31" /></Pressable>
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** Choose the shop product for a scanned line: the closest matches first, then search; or create one. */
export function ProductPickerSheet({ line, products, canCreate, onPick, onCreate, onClose }: { line: ReviewLine; products: ProductRecord[]; canCreate: boolean; onPick: (product: ProductRecord, optionId?: string) => void; onCreate: () => void; onClose: () => void }) {
  const [search, setSearch] = useState('');
  const choices = productChoices(line, products, search);
  const scores = new Map(line.scanned.candidates.map((candidate) => [candidate.productId, candidate.score]));
  return (
    <Sheet title="Choose product" onClose={onClose}>
      <Text style={styles.meta}>Written on the bill: <Text style={styles.bold}>{line.scanned.text || line.scanned.name}</Text></Text>
      <TextInput accessibilityLabel="Search products" placeholder="Search name or SKU" placeholderTextColor="#89918C" value={search} onChangeText={setSearch} autoCapitalize="none" style={styles.input} />
      {!search && line.scanned.candidates.length ? <Text style={styles.section}>Closest matches</Text> : null}
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.list}>
        {choices.map((product) => (
          <View key={product.id} style={styles.choice}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Use ${product.name}`} onPress={() => onPick(product)} style={styles.choiceMain}>
              <View style={styles.fill}>
                <Text style={styles.bold}>{product.name}</Text>
                <Text style={styles.meta}>{product.sku} · {isAluminiumSection(product) ? 'Aluminium section' : `${formatMoney(Number(product.sellingPrice))} / ${formatUnitLabel(product.unit)}`}{!search && scores.has(product.id) ? ` · ${Math.round((scores.get(product.id) ?? 0) * 100)}% match` : ''}</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color="#737B77" />
            </Pressable>
            {product.sellingOptions?.length ? (
              <View style={styles.options}>
                {product.sellingOptions.map((option) => (
                  <Pressable key={option.id} accessibilityRole="button" accessibilityLabel={`Use ${product.name}, ${option.name}`} onPress={() => onPick(product, option.id)} style={styles.option}>
                    <Text style={styles.green}>{option.name} · {formatMoney(Number(option.sellingPrice))}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        ))}
        {!choices.length ? <Text style={styles.meta}>No products found.</Text> : null}
      </ScrollView>
      {canCreate ? <ActionButton fullWidth variant="secondary" title={`Create “${(search || line.scanned.name).slice(0, 30)}” as a new product`} onPress={onCreate} /> : null}
    </Sheet>
  );
}

/**
 * Changes one scanned line: its product, quantity and rate, or the pieces and
 * cut feet of an aluminium section. Slides up over the list; Save keeps the
 * changes and counts the line as checked.
 */
export function LineEditSheet({ line, product, number, onSave, onChangeProduct, onRemove, onClose }: {
  line: ReviewLine; product: ProductRecord | undefined; number: number;
  onSave: (change: { quantity: string; price: string; pieces?: string; feet?: string }) => void; onChangeProduct: () => void; onRemove: () => void; onClose: () => void;
}) {
  const [quantity, setQuantity] = useState(line.quantity);
  const [price, setPrice] = useState(line.price);
  const [cut, setCut] = useState({ productId: line.productId ?? '', pieces: line.pieces ?? '', feet: line.feet ?? '' });
  const section = Boolean(line.section);
  const unit = product ? product.sellingOptions?.find((option) => option.id === line.optionId)?.name ?? formatUnitLabel(product.unit) : line.scanned.unit ? formatUnitLabel(line.scanned.unit) : '';
  const problem = product ? reviewLineError({ ...line, quantity, price, pieces: cut.pieces, feet: cut.feet }, product) : '';
  const amount = (Number(quantity) || 0) * (Number(price) || 0);
  const written = line.scanned.text || line.scanned.name;
  return (
    <Sheet title={product?.name ?? `Line ${number}`} onClose={onClose}>
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.list} contentContainerStyle={{ gap: 10 }}>
        {written ? <Text style={styles.meta}>Bill says: <Text style={styles.bold}>{written}</Text></Text> : <Text style={styles.meta}>Added by you; it is not on the photo.</Text>}
        <Pressable accessibilityRole="button" accessibilityLabel={product ? `Change product, now ${product.name}` : 'Choose product'} onPress={onChangeProduct} style={styles.productBox}>
          <Text numberOfLines={2} style={[styles.bold, styles.fill, !product && styles.missing]}>{product ? product.name : 'No product chosen'}</Text>
          <Text style={styles.green}>{product ? 'Change product' : 'Choose product'}</Text>
        </Pressable>
        {section ? <>
          <SectionRow name="On this bill" row={cut} onChange={setCut} />
          <Text style={styles.meta}>Weight and rate are on the line of the whole finish.</Text>
        </> : <><View style={styles.fields}>
          <View style={styles.field}>
            <Text style={styles.small}>{`Qty${unit ? ` (${unit})` : ''}`}</Text>
            <TextInput accessibilityLabel={`Quantity, line ${number}`} value={quantity} onChangeText={setQuantity} keyboardType="decimal-pad" selectTextOnFocus style={styles.input} />
          </View>
          <View style={styles.field}>
            <Text style={styles.small}>Rate (₹{unit ? ` per ${unit}` : ''})</Text>
            <TextInput accessibilityLabel={`Rate, line ${number}`} value={price} onChangeText={setPrice} keyboardType="decimal-pad" selectTextOnFocus style={styles.input} />
          </View>
        </View>
        <View style={styles.amountBox}>
          <Text style={[styles.meta, styles.fill]}>Amount</Text>
          <Text style={styles.title}>{formatMoney(amount)}</Text>
        </View></>}
        {line.converted && quantity === line.quantity ? <Text style={styles.meta}>Converted {line.converted}</Text> : null}
        {!section && line.scanned.amount && Math.abs(Number(line.scanned.amount) - amount) > 1 ? <Text style={styles.meta}>The bill says {formatMoney(Number(line.scanned.amount))} for this line.</Text> : null}
        <FormError message={section ? '' : problem} />
      </ScrollView>
      <View style={styles.row}>
        <View style={styles.fill}><ActionButton fullWidth variant="secondary" title="Remove" onPress={onRemove} /></View>
        <View style={{ flex: 2 }}><ActionButton fullWidth title="Save" disabled={!product || Boolean(problem)} onPress={() => onSave({ quantity, price, ...(section ? { pieces: cut.pieces, feet: cut.feet } : {}) })} /></View>
      </View>
    </Sheet>
  );
}

/**
 * Creates a product from a scanned line, filled in from the bill. With
 * inventory.adjust it can also record opening stock, so the sale isn't blocked
 * for a product the shop has never stocked in Invento.
 */
export function NewProductSheet({ line, name: initialName, products, canAdjustStock, onCreated, onClose }: { line: ReviewLine; name: string; products: ProductRecord[]; canAdjustStock: boolean; onCreated: (product: ProductRecord, notice: string) => void; onClose: () => void }) {
  const [name, setName] = useState(initialName.trim().slice(0, 120));
  const [sku, setSku] = useState(() => suggestSku(initialName, products.map((product) => product.sku)));
  const [unit, setUnit] = useState(line.scanned.unit ?? 'PIECE');
  const [price, setPrice] = useState(line.price);
  // Pieces in one box or pack, so the product can also be sold by the piece.
  const [pieces, setPieces] = useState('');
  const grouped = unit === 'BOX' || unit === 'PACK';
  const piecesPerUnit = grouped && pieces ? Number(pieces) : null;
  const [stockOn, setStockOn] = useState(canAdjustStock);
  const [stock, setStock] = useState(line.scanned.quantity ?? line.quantity ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const problem = !name.trim() ? 'Enter the product name.'
    : !SKU.test(sku) ? 'SKU can use letters, digits, dot, dash and underscore.'
    : products.some((product) => product.sku.toUpperCase() === sku.toUpperCase()) ? 'Another product already uses this SKU.'
    : !PRICE.test(price) || Number(price) <= 0 ? 'Enter a selling price greater than zero.'
    : grouped && piecesPerUnitError(pieces) ? piecesPerUnitError(pieces)
    : stockOn && (!QUANTITY.test(stock) || Number(stock) <= 0 || (unit === 'PIECE' && !Number.isInteger(Number(stock)))) ? 'Enter the opening stock, or turn it off.'
    : stockOn && openingStockError(stock, unit, piecesPerUnit) ? openingStockError(stock, unit, piecesPerUnit)
    : '';
  const save = async () => {
    const session = appSession.current;
    if (!session || saving || problem) return;
    setSaving(true); setError('');
    try {
      const product = await createProduct(session, { name: name.trim(), sku: sku.trim(), unit, sellingPrice: Number(price).toFixed(2), purchasePrice: '0', minimumStock: '0', ...(piecesPerUnit ? { piecesPerUnit } : {}) });
      let notice = `${product.name} added. Set its purchase price later in Products.`;
      if (stockOn) {
        try { await recordOpeningStock(session, product.id, stock); notice = `${product.name} added with ${stock} ${formatUnitLabel(unit)} opening stock.`; }
        catch (cause) { notice = `${product.name} added, but opening stock was not recorded: ${cause instanceof Error ? cause.message : 'try again in Products'}.`; }
      }
      onCreated(product, notice);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create the product.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Sheet title="New product" onClose={onClose}>
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.list} contentContainerStyle={{ gap: 10 }}>
        <Text style={styles.meta}>From the bill: <Text style={styles.bold}>{line.scanned.text || line.scanned.name}</Text></Text>
        <Text style={styles.label}>Name</Text>
        <TextInput accessibilityLabel="Product name" value={name} onChangeText={setName} style={styles.input} />
        <Text style={styles.label}>SKU</Text>
        <TextInput accessibilityLabel="SKU" value={sku} onChangeText={setSku} autoCapitalize="characters" style={styles.input} />
        <Text style={styles.label}>Unit</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {sellingUnitChoices(unit).map((choice) => (
            <Pressable key={choice} accessibilityRole="button" accessibilityState={{ selected: unit === choice }} onPress={() => setUnit(choice)} style={[styles.option, unit === choice && styles.optionSelected]}>
              <Text style={unit === choice ? styles.optionTextSelected : styles.green}>{formatUnitLabel(choice)}</Text>
            </Pressable>
          ))}
        </ScrollView>
        {grouped ? (
          <>
            <Text style={styles.label}>Pieces per {unit === 'BOX' ? 'box' : 'pack'} · optional</Text>
            <TextInput accessibilityLabel={`Pieces per ${unit === 'BOX' ? 'box' : 'pack'}`} value={pieces} onChangeText={(value) => { if (/^\d{0,6}$/.test(value)) setPieces(value); }} keyboardType="number-pad" placeholder="e.g. 24" placeholderTextColor="#89918C" style={styles.input} />
            <Text style={styles.meta}>Fill this in to also sell single pieces.</Text>
          </>
        ) : null}
        <Text style={styles.label}>Selling price (₹ per {formatUnitLabel(unit)})</Text>
        <TextInput accessibilityLabel="Selling price" value={price} onChangeText={setPrice} keyboardType="decimal-pad" style={styles.input} />
        {canAdjustStock ? (
          <>
            <View style={styles.row}>
              <Text style={[styles.label, styles.fill]}>Record opening stock</Text>
              <Switch accessibilityLabel="Record opening stock" value={stockOn} onValueChange={setStockOn} />
            </View>
            {stockOn ? <TextInput accessibilityLabel="Opening stock" value={stock} onChangeText={setStock} keyboardType="decimal-pad" style={styles.input} /> : null}
            <Text style={styles.meta}>A sale can only use stock the shop has. Opening stock defaults to the quantity on this bill.</Text>
          </>
        ) : <Text style={styles.meta}>This product will have no stock, so the sale will ask for stock before saving. Ask someone who can adjust stock to add it.</Text>}
        <FormError message={error || (name || sku ? problem : '')} />
      </ScrollView>
      <ActionButton fullWidth title={saving ? 'Creating…' : 'Create product'} disabled={saving || Boolean(problem)} onPress={() => void save()} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { maxHeight: '90%', backgroundColor: '#FFFFFF', borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 16, paddingBottom: 28, gap: 10 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center' },
  title: { flex: 1, fontSize: 18, fontWeight: '800', color: '#24332A' },
  closeButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#DEE5E1', borderRadius: 10, paddingHorizontal: 12, color: '#111827', backgroundColor: '#FFFFFF' },
  list: { flexGrow: 0 },
  section: { fontWeight: '700', color: '#24332A' },
  choice: { borderBottomWidth: 1, borderBottomColor: '#EEF1EF', paddingVertical: 6 },
  choiceMain: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 8 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingBottom: 6 },
  option: { minHeight: 36, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 8, backgroundColor: '#F3F5F4' },
  optionSelected: { backgroundColor: '#176B50' },
  optionTextSelected: { color: '#FFFFFF', fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fill: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '700', color: '#24332A' },
  meta: { color: '#737B77' },
  label: { fontWeight: '700', color: '#24332A' },
  green: { color: '#176B50', fontWeight: '700' },
  small: { color: '#737B77', fontSize: 12, fontWeight: '700' },
  missing: { color: '#B42318' },
  productBox: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: '#DEE5E1', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  fields: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  field: { flex: 1, minWidth: 0, gap: 5 },
  amountBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F1F7F4', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
});
