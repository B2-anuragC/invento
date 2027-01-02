import { isAluminiumSection, sectionStockText } from '@invento/shared';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';

import { Ionicons } from './ui/icon';
import { newSectionDraft, sectionDraftError, sectionLabel, sectionShortWarning, type SectionDraft } from '@/services/aluminium';

type SectionProduct = { id: string; name: string; status?: string; finishId?: string | null; section?: string | null; pieceLengthFeet?: string | number | null };
const PIECES = /^\d{0,8}$/;
const FEET = /^\d{0,6}(?:\.\d{0,2})?$/;
const LENGTH = /^\d{0,3}(?:\.\d{0,2})?$/;

function Field({ label, name, value, pattern, placeholder, disabled, invalid, onChange }: { label: string; name: string; value: string; pattern: RegExp; placeholder: string; disabled?: boolean; invalid: boolean; onChange: (value: string) => void }) {
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={`${label} of ${name}`} value={value} editable={!disabled} keyboardType={pattern === PIECES ? 'number-pad' : 'decimal-pad'} onChangeText={(typed) => { const next = typed.replace(',', '.'); if (pattern.test(next)) onChange(next); }} placeholder={placeholder} placeholderTextColor="#9CA3AF" style={[styles.input, invalid ? styles.invalid : null]} />
  </View>;
}

/** Pieces and cut feet of one section, with its full length on a purchase. */
export function SectionRow({ name, group, detail, row, onChange, onRemove, withLength, ownLength, disabled, warning, error }: { name: string; /** Which bundle it is in, for the labels read aloud. */ group?: string; detail?: string; row: SectionDraft; onChange: (row: SectionDraft) => void; onRemove?: () => void; withLength?: boolean; ownLength?: string | number | null; disabled?: boolean; warning?: string; error?: string }) {
  const problem = error || sectionDraftError(row);
  const label = group ? `${name}, ${group}` : name;
  return <View style={styles.row}>
    <View style={styles.head}>
      <View style={{ flex: 1 }}><Text style={styles.name}>{name}</Text>{detail ? <Text style={styles.help}>{detail}</Text> : null}</View>
      {onRemove ? <Pressable accessibilityRole="button" accessibilityLabel={`Remove section ${label}`} disabled={disabled} onPress={onRemove} style={styles.remove}><Ionicons name="close" size={18} color="#A74737" /></Pressable> : null}
    </View>
    <View style={styles.fields}>
      <Field label="Pieces" name={label} value={row.pieces} pattern={PIECES} placeholder="0" disabled={disabled} invalid={!!problem} onChange={(pieces) => onChange({ ...row, pieces })} />
      <Field label="Cut feet" name={label} value={row.feet} pattern={FEET} placeholder="0" disabled={disabled} invalid={!!problem} onChange={(feet) => onChange({ ...row, feet })} />
      {withLength ? <Field label="Length (ft)" name={label} value={row.lengthFeet ?? ''} pattern={LENGTH} placeholder={String(Number(ownLength) || 16)} disabled={disabled} invalid={!!problem} onChange={(lengthFeet) => onChange({ ...row, lengthFeet })} /> : null}
    </View>
    {problem ? <Text accessibilityLiveRegion="polite" style={styles.error}>{problem}</Text> : warning ? <Text accessibilityLiveRegion="polite" style={styles.warning}>{warning}</Text> : null}
  </View>;
}

/**
 * The sections named under one aluminium line: the finish is weighed and
 * priced as a whole, so a section has only its pieces and cut feet. `stock`
 * (feet by section) is given on a sale and warns, without blocking, when a
 * section is short; `held` is what the bill being edited already took.
 */
export function SectionFields({ finishId, finishName, products, rows, onChange, stock, held, withLength, group, disabled, error, style }: { finishId: string; finishName: string; products: readonly SectionProduct[]; rows: readonly SectionDraft[]; onChange: (rows: SectionDraft[]) => void; stock?: Record<string, string | number | undefined>; held?: Record<string, number>; withLength?: boolean; group?: string; disabled?: boolean; error?: string; style?: StyleProp<ViewStyle> }) {
  const [choosing, setChoosing] = useState(false);
  const [search, setSearch] = useState('');
  const sections = products.filter((product) => product.finishId === finishId && isAluminiumSection(product));
  const free = sections.filter((product) => product.status !== 'INACTIVE' && !rows.some((row) => row.productId === product.id)).sort((a, b) => sectionLabel(a).localeCompare(sectionLabel(b), undefined, { numeric: true }));
  const query = search.trim().toLowerCase();
  const shown = free.filter((product) => !query || sectionLabel(product).toLowerCase().includes(query));
  const open = choosing || !rows.length;
  const add = (product: SectionProduct) => { onChange([...rows, newSectionDraft(product.id)]); setSearch(''); setChoosing(false); };
  return <View style={[styles.box, style]}>
    <Text style={styles.title}>Sections{rows.length ? ` · ${rows.length}` : ''}</Text>
    {rows.map((row, index) => {
      const product = sections.find((entry) => entry.id === row.productId);
      const name = sectionLabel(product);
      const inStock = stock?.[row.productId];
      return <SectionRow key={row.productId} name={name} group={group} row={row} withLength={withLength} ownLength={product?.pieceLengthFeet} disabled={disabled}
        detail={stock ? `${sectionStockText(inStock ?? 0, product?.pieceLengthFeet)} in stock` : undefined}
        warning={stock ? sectionShortWarning(row, product, inStock, held?.[row.productId]) : undefined}
        onChange={(next) => onChange(rows.map((entry, i) => (i === index ? next : entry)))}
        onRemove={() => onChange(rows.filter((_, i) => i !== index))} />;
    })}
    {open && free.length ? <>
      <Text style={styles.label}>{rows.length ? 'Choose a section to add' : `Which ${finishName} sections are on this line?`}</Text>
      {free.length > 8 ? <TextInput accessibilityLabel="Search sections" value={search} onChangeText={setSearch} editable={!disabled} placeholder="Search sections" placeholderTextColor="#9CA3AF" style={styles.input} /> : null}
      <View style={styles.chips}>{shown.slice(0, 24).map((product) => <Pressable key={product.id} accessibilityRole="button" accessibilityLabel={`Add section ${sectionLabel(product)}${group ? ` to ${group}` : ''}`} disabled={disabled} onPress={() => add(product)} style={styles.chip}><Text style={styles.chipText}>+ {sectionLabel(product)}</Text></Pressable>)}</View>
      {!shown.length ? <Text style={styles.help}>No section matches.</Text> : shown.length > 24 ? <Text style={styles.help}>{shown.length - 24} more. Search to find them.</Text> : null}
    </> : null}
    {!open && free.length ? <Pressable accessibilityRole="button" disabled={disabled} onPress={() => setChoosing(true)} style={styles.add}><Ionicons name="add" size={18} color="#176B50" /><Text style={styles.chipText}>Add section</Text></Pressable> : null}
    {!rows.length && !free.length ? <Text style={styles.help}>{finishName} has no sections yet. Add them on the Aluminium page.</Text> : null}
    {error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  box: { gap: 8, marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: '#F3F7F5' },
  title: { color: '#24332A', fontSize: 13, fontWeight: '800' },
  row: { gap: 6, padding: 10, borderRadius: 10, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E0E6E2' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { color: '#24332A', fontSize: 14, fontWeight: '700' },
  remove: { minWidth: 44, minHeight: 36, alignItems: 'center', justifyContent: 'center' },
  fields: { flexDirection: 'row', gap: 8 },
  field: { flex: 1, gap: 4 },
  label: { color: '#43554B', fontSize: 12, fontWeight: '700' },
  input: { minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#DFE5E1', color: '#24332A', backgroundColor: '#FFFFFF', fontSize: 14 },
  invalid: { borderColor: '#A74737' },
  error: { color: '#A74737', fontSize: 12, lineHeight: 17 },
  warning: { color: '#8A5A00', fontSize: 12, lineHeight: 17 },
  help: { color: '#737B77', fontSize: 12, lineHeight: 17 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CFDFD5', backgroundColor: '#FFFFFF', justifyContent: 'center' },
  chipText: { color: '#176B50', fontWeight: '700' },
  add: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
});
