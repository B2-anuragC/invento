import { StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';

/** Pieces (lengths) of an aluminium section, typed beside its kg. 0 is a cut piece; the price always follows the kg. */
export function PiecesField({ label = 'Pieces', name, value, onChange, error, disabled, style, showHelp = true }: { label?: string; name: string; value: string; onChange: (value: string) => void; error?: string; disabled?: boolean; style?: StyleProp<ViewStyle>; showHelp?: boolean }) {
  return <View style={[styles.field, style]}>
    <Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={`${label} of ${name}`} value={value} editable={!disabled} onChangeText={(next) => { if (/^\d{0,8}$/.test(next)) onChange(next); }} keyboardType="number-pad" placeholder="0 for a cut piece" placeholderTextColor="#9CA3AF" style={[styles.input, error ? styles.invalid : null]} />
    {error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : showHelp ? <Text style={styles.help}>Counted for stock only. The amount is kg × rate.</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  field: { gap: 5, marginTop: 10 },
  label: { color: '#43554B', fontSize: 12, fontWeight: '700' },
  input: { minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#DFE5E1', color: '#24332A', backgroundColor: '#FFFFFF', fontSize: 14 },
  invalid: { borderColor: '#A74737' },
  error: { color: '#A74737', fontSize: 12, lineHeight: 17 },
  help: { color: '#737B77', fontSize: 12, lineHeight: 17 },
});
