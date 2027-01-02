import { StyleSheet, Text, View } from 'react-native';

import { sectionAmountText, weighedGroups, type WeighedText } from '@/services/aluminium';

/** The sections under an aluminium line of a saved bill: names with pieces and feet, never a weight or price; on a purchase in bundles, under each bundle and its weight. */
export function SectionLines(line: WeighedText) {
  const groups = weighedGroups(line);
  if (!groups.length) return null;
  return <>{groups.map((group, index) => <View key={index} style={styles.box}>{group.title ? <Text style={styles.title}>{group.title}</Text> : null}{group.sections.map((row) => <View key={row.productId} style={styles.row}><Text style={[styles.text, { flex: 1 }]}>{row.name}</Text><Text style={styles.amount}>{sectionAmountText(row)}</Text></View>)}</View>)}</>;
}
const styles = StyleSheet.create({ box: { gap: 2, marginTop: 4, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: '#CFDFD5' }, row: { flexDirection: 'row', gap: 10 }, text: { color: '#58665E', fontSize: 12, lineHeight: 18 }, title: { color: '#24332A', fontSize: 12, lineHeight: 18, fontWeight: '800' }, amount: { color: '#24332A', fontSize: 12, lineHeight: 18, fontWeight: '700' } });
