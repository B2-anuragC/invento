import { Ionicons } from '@/components/ui/icon';
import type { Tone } from '@/components/bill-scan-preview';
import { sectionRowText, type FinishGroup, type ReviewLine, type RowAction } from '@/services/bill-scan';
import { formatMoney } from '@/services/format';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

export const ACTION_TONE: Record<RowAction, Tone> = { done: 'green', ok: 'amber', choose: 'red', fix: 'red', undo: 'grey' };
const EDGE: Record<Tone, string> = { green: '#176B50', amber: '#D99A00', red: '#B42318', grey: '#9CA3AF' };
const FILL: Record<Tone, string> = { green: '#FFFFFF', amber: '#FFFCF3', red: '#FFF8F7', grey: '#F7F8F7' };
const BUTTON_TEXT: Record<RowAction, string> = { done: '', ok: 'OK', choose: 'Choose', fix: 'Fix', undo: 'Undo' };

const plain = (value: string) => (Number.isFinite(Number(value)) && value !== '' ? Number(value).toString() : '—');
export const amountOf = (line: Pick<ReviewLine, 'quantity' | 'price'>) => (Number(line.quantity) || 0) * (Number(line.price) || 0);

/** "12.4 kg × ₹280", or "3 pcs + 5 ft" for an aluminium section. */
export function quantityText(line: ReviewLine, unit: string): string {
  if (line.section) return sectionRowText(line);
  return `${plain(line.quantity)}${unit ? ` ${unit}` : ''} × ₹${plain(line.price)}`;
}

/**
 * One scanned line as a short row: what it is, quantity × rate, the amount,
 * and what to do about it on the row itself (confirm, choose its product, fix
 * it, remove it, or bring it back). Tapping the row opens it for changes.
 */
export function ReviewRow({ number, line, name, unit, action, selected, nested, onY, onOpen, onAction, onRemove }: {
  number: number; line: ReviewLine; name: string; unit: string; action: RowAction; selected: boolean; nested?: boolean;
  /** Where the row sits in its parent, to scroll to it. */
  onY?: (y: number) => void; onOpen: () => void; onAction: () => void; onRemove: () => void;
}) {
  const tone = ACTION_TONE[action];
  const removed = action === 'undo';
  return (
    <View onLayout={onY ? (event) => onY(event.nativeEvent.layout.y) : undefined} style={[nested ? styles.nested : styles.row, { backgroundColor: FILL[tone] }, !nested && { borderLeftColor: EDGE[tone] }, selected && styles.selected]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Line ${number}, ${name}, ${quantityText(line, unit)}${line.section ? '' : `, ${formatMoney(amountOf(line))}`}. Open to change.`} accessibilityState={{ selected }} onPress={onOpen} style={styles.main}>
        <View style={[styles.number, nested ? { borderWidth: 1, borderColor: EDGE[tone], backgroundColor: '#FFFFFF' } : { backgroundColor: EDGE[tone] }]}><Text style={[styles.numberText, nested && { color: EDGE[tone] }]}>{number}</Text></View>
        <View style={styles.fill}>
          <Text numberOfLines={2} style={[styles.name, action === 'choose' && styles.red, removed && styles.struck]}>{name}</Text>
          <Text numberOfLines={1} style={styles.meta}>{quantityText(line, unit)}</Text>
        </View>
        {line.section ? null : <Text style={[styles.amount, removed && styles.struck]}>{formatMoney(amountOf(line))}</Text>}
      </Pressable>
      {action === 'done' ? (
        <View accessible accessibilityLabel="Read fine" style={styles.tick}><Ionicons name="checkmark" size={20} color="#176B50" /></View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action === 'ok' ? `Line ${number} is right` : action === 'choose' ? `Choose product for line ${number}` : action === 'fix' ? `Fix line ${number}` : `Add line ${number} back`}
          onPress={onAction}
          hitSlop={6}
          style={[styles.button, action === 'undo' ? styles.undo : { backgroundColor: EDGE[tone] }]}
        >
          {action === 'ok' ? <Ionicons name="checkmark" size={16} color="#FFFFFF" /> : null}
          <Text style={[styles.buttonText, action === 'undo' && styles.green]}>{BUTTON_TEXT[action]}</Text>
        </Pressable>
      )}
      {removed ? null : (
        <Pressable accessibilityRole="button" accessibilityLabel={`Remove line ${number}`} onPress={onRemove} hitSlop={6} style={styles.remove}>
          <Ionicons name="close" size={18} color="#737B77" />
        </Pressable>
      )}
    </View>
  );
}

const FINISH_COLOR = ['#6B7785', '#B8743A', '#7A5230', '#176B50', '#5B5FA8'];

/**
 * One aluminium finish on the bill as a single row with its total kg and
 * amount; opened, it lists the weight and the sections under it.
 */
export function FinishGroupCard({ group, index, open, onToggle, onY, children }: { group: FinishGroup; index: number; open: boolean; onToggle: () => void; onY?: (y: number) => void; children: ReactNode }) {
  const color = FINISH_COLOR[index % FINISH_COLOR.length];
  const tone: Tone = group.action === 'choose' ? 'red' : group.action === 'ok' ? 'amber' : 'green';
  const kg = Number(group.kg.toFixed(3)).toString();
  const summary = `${group.sections} section${group.sections === 1 ? '' : 's'} · ${kg} kg${group.rate ? ` · ₹${Number(group.rate)}/kg` : ''}`;
  return (
    <View onLayout={onY ? (event) => onY(event.nativeEvent.layout.y) : undefined} style={[styles.group, { borderLeftColor: color }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${group.name} aluminium, ${summary}, ${formatMoney(group.amount)}${tone === 'green' ? '' : tone === 'amber' ? ', has a line to check' : ', has a line to fix'}`} accessibilityState={{ expanded: open }} onPress={onToggle} style={styles.groupHead}>
        <View style={[styles.letter, { backgroundColor: color }]}><Text style={styles.numberText}>{group.name.slice(0, 1).toUpperCase()}</Text></View>
        <View style={styles.fill}>
          <Text numberOfLines={1} style={styles.groupName}>{group.name} aluminium</Text>
          <Text numberOfLines={1} style={styles.meta}>{summary}</Text>
        </View>
        <Text style={styles.groupAmount}>{formatMoney(group.amount)}</Text>
        {tone === 'green' ? <Ionicons name="checkmark" size={20} color="#176B50" /> : <View style={[styles.flag, { backgroundColor: EDGE[tone] }]}><Text style={styles.buttonText}>{tone === 'amber' ? 'Check' : 'Fix'}</Text></View>}
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={20} color="#58665E" />
      </Pressable>
      {open ? children : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10, borderWidth: 1, borderColor: '#DEE6E1', borderLeftWidth: 5, paddingVertical: 6, paddingLeft: 10, paddingRight: 8, minHeight: 56 },
  nested: { flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: 1, borderTopColor: '#E8EEEA', paddingVertical: 6, paddingLeft: 12, paddingRight: 8, minHeight: 54 },
  selected: { borderColor: '#176B50', backgroundColor: '#F4FAF7' },
  main: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  number: { minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  numberText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12 },
  name: { color: '#24332A', fontWeight: '700', fontSize: 14 },
  meta: { color: '#58665E', fontSize: 12.5 },
  amount: { color: '#24332A', fontWeight: '800', fontSize: 14 },
  red: { color: '#B42318' },
  struck: { textDecorationLine: 'line-through', color: '#737B77' },
  tick: { minWidth: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  button: { minWidth: 58, height: 34, borderRadius: 17, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  undo: { borderWidth: 1, borderColor: '#176B50', backgroundColor: '#FFFFFF' },
  buttonText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },
  green: { color: '#176B50' },
  remove: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: '#DEE6E1', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  group: { borderRadius: 10, borderWidth: 1, borderColor: '#DEE6E1', borderLeftWidth: 5, overflow: 'hidden', backgroundColor: '#FFFFFF' },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingLeft: 10, paddingRight: 10, minHeight: 58, backgroundColor: '#F3F6F5' },
  letter: { width: 24, height: 24, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  groupName: { color: '#24332A', fontWeight: '800', fontSize: 15 },
  groupAmount: { color: '#24332A', fontWeight: '800', fontSize: 15 },
  flag: { height: 24, borderRadius: 12, paddingHorizontal: 9, justifyContent: 'center' },
});
