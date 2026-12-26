import { Children, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Ionicons } from '@/components/ui/icon';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { HeaderIconButton, screenStyles } from './screen-heading';
import { listingCardWidth, listingColumns } from '@/services/list-rows';

export type ListingView = 'list' | 'grid';

export function ListingViewToggle({ value, onChange }: { value: ListingView; onChange: (value: ListingView) => void }) {
  return <View style={styles.toggle}>
    {(['list', 'grid'] as const).map((mode) => <Pressable key={mode} accessibilityRole="button" accessibilityLabel={`Show ${mode} view`} accessibilityState={{ selected: value === mode }} onPress={() => onChange(mode)} style={[styles.option, value === mode && styles.selected]}>
      <Ionicons name={mode === 'grid' ? 'grid-outline' : 'list-outline'} size={17} color={value === mode ? '#FFFFFF' : '#737B77'} />
      <Text style={[styles.label, value === mode && styles.selectedLabel]}>{mode === 'grid' ? 'Grid' : 'List'}</Text>
    </Pressable>)}
  </View>;
}

/** The view switch as one header icon button (F8): it shows the view it switches to. */
export function ListingViewButton({ value, onChange, gridName = 'grid' }: { value: ListingView; onChange: (value: ListingView) => void; gridName?: string }) {
  const next = value === 'grid' ? 'list' : 'grid';
  return <HeaderIconButton icon={next === 'grid' ? 'grid-outline' : 'list-outline'} label={`Show ${next === 'grid' ? gridName : 'list'} view`} onPress={() => onChange(next)} />;
}

type ListEntry<T> = { kind: 'bar'; key: string } | { kind: 'top'; key: string } | { kind: 'item'; key: string; item: T; index: number };

export type StickyBarListProps<T> = {
  /** Title, actions and summary: scrolls away. */
  header: ReactElement;
  /** Search and filter bar: stays at the top while the list scrolls. */
  bar: ReactElement;
  /** Notices, loading, error and empty states: scroll with the list, just under the bar. */
  top?: ReactNode;
  data: readonly T[];
  keyExtractor: (item: T) => string;
  renderItem: (item: T, position: { index: number; count: number }) => ReactElement | null;
  footer?: ReactElement | null;
  /** Pull to refresh; `refreshing` shows the spinner. */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Width available to the rows (inside the screen padding), for grids. */
  onContentWidth?: (width: number) => void;
  initialNumToRender?: number;
};

/**
 * A long list screen with a scrolling header and a sticky search bar (F8), as a
 * virtualized FlatList: only the rows near the screen are rendered, so a shop
 * with thousands of products or bills scrolls smoothly on a low-end phone.
 */
export function StickyBarList<T>({ header, bar, top, data, keyExtractor, renderItem, footer, onRefresh, refreshing = false, onContentWidth, initialNumToRender = 12 }: StickyBarListProps<T>) {
  const entries: ListEntry<T>[] = [
    { kind: 'bar', key: '__bar' },
    ...(top ? [{ kind: 'top' as const, key: '__top' }] : []),
    ...data.map((item, index) => ({ kind: 'item' as const, key: keyExtractor(item), item, index })),
  ];
  return <FlatList
    data={entries}
    keyExtractor={(entry) => entry.key}
    renderItem={({ item: entry }) => entry.kind === 'bar' ? bar : entry.kind === 'top' ? <View>{top}</View> : renderItem(entry.item, { index: entry.index, count: data.length })}
    ListHeaderComponent={header}
    ListFooterComponent={footer ?? undefined}
    // Index 0 is the header, so the bar (the first entry) is 1.
    stickyHeaderIndices={[1]}
    contentContainerStyle={screenStyles.listContent}
    keyboardShouldPersistTaps="handled"
    keyboardDismissMode="on-drag"
    automaticallyAdjustKeyboardInsets
    initialNumToRender={initialNumToRender}
    maxToRenderPerBatch={10}
    windowSize={9}
    onLayout={onContentWidth ? (event) => onContentWidth(Math.min(event.nativeEvent.layout.width, 680) - 32) : undefined}
    refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={['#176B50']} tintColor="#176B50" /> : undefined}
  />;
}

/** Rows that sit together in one white card: the first and last rows carry the card's rounded edges. */
export function cardCellStyle(index: number, count: number): StyleProp<ViewStyle> {
  return [styles.cardCell, index === 0 && styles.cardCellFirst, index === count - 1 && styles.cardCellLast];
}

/** True once `flag` has stayed true for `ms`, so a quick reload from the phone does not flash a spinner. */
export function useDelayedFlag(flag: boolean, ms = 400) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!flag) return;
    const timer = setTimeout(() => setShown(true), ms);
    return () => { clearTimeout(timer); setShown(false); };
  }, [flag, ms]);
  return flag && shown;
}

/** A small "Updating…" line shown while a list refreshes with its old rows still on screen. */
export function RefreshingNote({ visible, label = 'Updating…' }: { visible: boolean; label?: string }) {
  if (!useDelayedFlag(visible)) return null;
  return <View accessibilityRole="progressbar" accessibilityLabel={label} style={styles.refreshing}><ActivityIndicator size="small" color="#176B50" /><Text style={styles.refreshingText}>{label}</Text></View>;
}

/**
 * Floats over a bill that is refreshing in the background: "Updating…" after a
 * moment, or "Could not refresh" with a retry when the reload failed and the
 * last copy is still shown.
 */
export function RefreshPill({ loading, error, onRetry, what }: { loading: boolean; error: string; onRetry: () => void; what: string }) {
  const slow = useDelayedFlag(loading);
  if (!slow && !error) return null;
  return <View pointerEvents="box-none" style={styles.pillWrap}>
    {slow ? <View accessibilityRole="progressbar" accessibilityLabel={`Updating this ${what}`} style={styles.pill}><ActivityIndicator size="small" color="#176B50" /><Text style={styles.refreshingText}>Updating…</Text></View>
      : <Pressable accessibilityRole="button" accessibilityLabel={`Could not refresh this ${what}: ${error}. Try again`} onPress={onRetry} style={styles.pill}><Text style={[styles.refreshingText, { color: '#A74737' }]}>Could not refresh · Try again</Text></Pressable>}
  </View>;
}

/** Grid columns and card width for a virtualized list, from the width the rows have. */
export function useListingGrid(view: ListingView, maxColumns: 2 | 3 = 3) {
  const [width, setWidth] = useState(0);
  const columns = listingColumns(view, width, maxColumns);
  return { columns, cardWidth: listingCardWidth(width, columns), onContentWidth: setWidth };
}

/** One row of grid cards (or a single list card) in a virtualized list. */
export function ListingRow({ cardWidth, children }: { cardWidth?: number; children: ReactNode }) {
  return <View style={styles.items}>
    {Children.toArray(children).map((child, index) => <View key={typeof child === 'object' && child && 'key' in child ? child.key : index} style={{ width: cardWidth ?? '100%' }}>{child}</View>)}
  </View>;
}

export function ListingLayout({ view, maxColumns = 3, children }: { view: ListingView; maxColumns?: 2 | 3; children: ReactNode }) {
  const [width, setWidth] = useState(0);
  const columns = listingColumns(view, width, maxColumns);
  // Rounded down: fractional widths plus the gaps can exceed the row by a sub-pixel and wrap every card onto its own row.
  const cardWidth = listingCardWidth(width, columns);
  return <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={styles.items}>
    {Children.toArray(children).map((child, index) => <View key={typeof child === 'object' && 'key' in child ? child.key : index} style={{ width: cardWidth ?? '100%' }}>{child}</View>)}
  </View>;
}

const styles = StyleSheet.create({
  toggle: { flexDirection: 'row', alignSelf: 'flex-start', borderWidth: 1, borderColor: '#E1E1E1', backgroundColor: '#FFFFFF', padding: 3, borderRadius: 12 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 12, borderRadius: 9 },
  selected: { backgroundColor: '#176B50' },
  label: { color: '#737B77', fontSize: 12, fontWeight: '700' },
  selectedLabel: { color: '#FFFFFF' },
  items: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, alignItems: 'stretch' },
  cardCell: { backgroundColor: '#FFFFFF', borderLeftWidth: 1, borderRightWidth: 1, borderColor: '#E5E7EB', paddingHorizontal: 14 },
  cardCellFirst: { borderTopWidth: 1, borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingTop: 4 },
  cardCellLast: { borderBottomWidth: 1, borderBottomLeftRadius: 16, borderBottomRightRadius: 16, paddingBottom: 4 },
  refreshing: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  refreshingText: { color: '#737B77', fontSize: 12, fontWeight: '600' },
  pillWrap: { position: 'absolute', bottom: 96, left: 0, right: 0, alignItems: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 14, borderRadius: 18, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#DDE4DE', elevation: 3, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
});
