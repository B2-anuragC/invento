import { Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { BUNDLES_MAX } from '@invento/shared';

import { Ionicons } from './ui/icon';
import { SectionFields } from './section-fields';
import { bundleDraftError, bundleDraftsKg, lineSectionsError, type BundleDraft, type WeighedDraft } from '@/services/aluminium';

type Props = {
  finishId: string; finishName: string; products: Parameters<typeof SectionFields>[0]['products'];
  /** The line's kg as typed; with bundles it is their total. */
  quantity: string; onChange: (next: WeighedDraft & { quantity: string }) => void;
  disabled?: boolean; showErrors?: boolean; style?: StyleProp<ViewStyle>;
} & WeighedDraft;

/**
 * What an aluminium purchase line is made of. Bought as one lot it is only its
 * sections, weighed by the line's own kg field; once a second bundle is added,
 * each bundle has its own weight and sections, and the line's kg is their total.
 */
export function BundleFields({ finishId, finishName, products, quantity, sections, bundles, onChange, disabled, showErrors, style }: Props) {
  const fields = (rows: BundleDraft['sections'], change: (rows: BundleDraft['sections']) => void, error?: string, group?: string) =>
    <SectionFields withLength finishId={finishId} finishName={finishName} products={products} rows={rows} group={group} disabled={disabled} onChange={change} error={error} style={{ marginTop: 0 }} />;
  const list = bundles ?? [{ kg: quantity, sections: sections ?? [] }];
  const update = (next: BundleDraft[]) => onChange(next.length > 1 ? { quantity: bundleDraftsKg(next), bundles: next, sections: undefined } : { quantity: next[0].kg, sections: next[0].sections, bundles: undefined });
  const edit = (index: number, change: Partial<BundleDraft>) => update(list.map((bundle, i) => (i === index ? { ...bundle, ...change } : bundle)));
  return <View style={[styles.stack, style]}>
    {bundles ? list.map((bundle, index) => {
      const error = showErrors ? bundleDraftError(bundle) : '';
      const noWeight = showErrors && !(Number(bundle.kg) > 0);
      return <View key={index} style={styles.bundle}>
        <View style={styles.head}>
          <Text style={styles.title}>Bundle {index + 1}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove bundle ${index + 1} of ${finishName}`} disabled={disabled} onPress={() => update(list.filter((_, i) => i !== index))} style={styles.remove}><Ionicons name="trash-outline" size={18} color="#A74737" /></Pressable>
        </View>
        <Text style={styles.label}>Weight (kg)</Text>
        <TextInput accessibilityLabel={`Weight of bundle ${index + 1} of ${finishName}`} value={bundle.kg} editable={!disabled} keyboardType="decimal-pad" placeholder="0" placeholderTextColor="#9CA3AF" onChangeText={(typed) => { const kg = typed.replace(',', '.'); if (/^\d{0,9}(?:\.\d{0,3})?$/.test(kg)) edit(index, { kg }); }} style={[styles.input, noWeight ? styles.invalid : null]} />
        {noWeight ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}
        {fields(bundle.sections, (rows) => edit(index, { sections: rows }), noWeight ? undefined : error, `bundle ${index + 1}`)}
      </View>;
    }) : fields(list[0].sections, (rows) => edit(0, { sections: rows }), showErrors ? lineSectionsError({ finishId }, sections) : undefined)}
    {list.length < BUNDLES_MAX ? <Pressable accessibilityRole="button" accessibilityLabel={`Add a bundle of ${finishName}`} disabled={disabled} onPress={() => update([...list, { kg: '', sections: [] }])} style={styles.add}><Ionicons name="add" size={18} color="#176B50" /><Text style={styles.addText}>Add bundle</Text></Pressable> : null}
    {!bundles ? <Text style={styles.help}>Came in more than one bundle? Add each with its own weight.</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 10, marginTop: 10 },
  bundle: { gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: '#CFDFD5', backgroundColor: '#FFFFFF' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: '#24332A', fontSize: 14, fontWeight: '800' },
  remove: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  label: { color: '#43554B', fontSize: 12, fontWeight: '700' },
  input: { minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#DFE5E1', color: '#24332A', backgroundColor: '#FFFFFF', fontSize: 14 },
  invalid: { borderColor: '#A74737' },
  error: { color: '#A74737', fontSize: 12, lineHeight: 17 },
  help: { color: '#737B77', fontSize: 12, lineHeight: 17 },
  add: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 10, borderWidth: 1, borderColor: '#CFDFD5', backgroundColor: '#FFFFFF' },
  addText: { color: '#176B50', fontWeight: '700' },
});
