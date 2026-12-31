import { aluminiumAccount, isAluminiumSection, type AccountFinish } from '@invento/shared';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Ionicons } from './ui/icon';
import { appSession, fetchFinishes, fetchInventory, fetchProducts } from '@/services/api';
import { indiaDate } from '@/services/dashboard-summary';
import { formatQuantity } from '@/services/format';

/**
 * Overview's way into the Aluminium page: kg and pieces in stock for each
 * finish, or the first step when no finish is set up. `reload` changes when a
 * sync ends, so the figures follow it.
 */
export function AluminiumCard({ reload }: { reload: unknown }) {
  const router = useRouter();
  const [finishes, setFinishes] = useState<AccountFinish[] | null>(null);
  useFocusEffect(useCallback(() => {
    const session = appSession.current;
    if (!session) return;
    let active = true;
    Promise.all([fetchFinishes(session), fetchProducts(session, { status: 'ACTIVE' }), fetchProducts(session, { status: 'INACTIVE' }), fetchInventory(session)])
      .then(([records, products, inactive, stock]) => {
        if (!active) return;
        const today = indiaDate(new Date());
        setFinishes(aluminiumAccount({ from: today, to: today, finishes: records, products: [...products, ...inactive].filter(isAluminiumSection), stock, movements: [], access: { cost: false, sales: false } }).finishes);
      })
      // The card still opens the page, which says what went wrong.
      .catch(() => undefined);
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload]));

  const rows = (finishes ?? []).map((finish) => ({ id: finish.finishId, name: finish.name, stock: formatQuantity(Number(finish.stock.kg), 'KG', finish.stock.pieces) }));
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Aluminium sections and kg account${rows.map((row) => `, ${row.name} ${row.stock}`).join('')}`} onPress={() => router.push('/aluminium')} style={styles.card}>
      <View style={styles.row}>
        <Ionicons name="layers-outline" size={20} color="#176B50" />
        <Text style={styles.title}>Aluminium</Text>
        <Ionicons name="chevron-forward" size={18} color="#176B50" />
      </View>
      {rows.map((row) => <View key={row.id} style={styles.row}><Text style={styles.name}>{row.name}</Text><Text style={styles.stock}>{row.stock}</Text></View>)}
      {finishes && !rows.length ? <Text style={styles.name}>Set up Silver, Color and Wooden rates to start.</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: 12, padding: 14, gap: 8, borderRadius: 14, borderWidth: 1, borderColor: '#E5E7EB', backgroundColor: '#FFFFFF' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { flex: 1, color: '#24332A', fontSize: 16, fontWeight: '800' },
  name: { flex: 1, color: '#58665E', fontSize: 13 },
  stock: { color: '#24332A', fontSize: 14, fontWeight: '700' },
});
