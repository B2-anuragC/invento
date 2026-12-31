import { StoredImage } from '@/components/stored-image';
import { ZoomableView } from '@/components/zoom';
import { Ionicons } from '@/components/ui/icon';
import { boxLayout } from '@/services/bill-scan';
import { fileSource } from '@/services/file-storage';
import type { ScanBox } from '@invento/shared';
import { useState, type ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Green: read fine. Amber: check it. Red: needs a product or a fix. Grey: removed. */
export type Tone = 'green' | 'amber' | 'red' | 'grey';
export const TONE_COLOR: Record<Tone, string> = { green: '#22C55E', amber: '#F59E0B', red: '#EF4444', grey: '#9CA3AF' };

export type PreviewLine = { id: string; number: number; label: string; box: ScanBox | null; tone: Tone };

const STRIP = 92;

function Box({ line, selected, style, onPress }: { line: PreviewLine; selected: boolean; style: object; onPress?: () => void }) {
  const color = TONE_COLOR[line.tone];
  const badge = <View style={[styles.badge, { backgroundColor: color }]}><Text style={styles.badgeText}>{line.number}</Text></View>;
  const look = [styles.box, style, { borderColor: color, borderWidth: selected ? 3 : 2 }, line.tone === 'grey' && styles.removed, selected && styles.selected];
  if (!onPress) return <View pointerEvents="none" style={look}>{badge}</View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={`Line ${line.number}: ${line.label}`} accessibilityState={{ selected }} onPress={onPress} hitSlop={4} style={look}>{badge}</Pressable>;
}

/**
 * The whole bill photo with a numbered box over every line that was read, in
 * the line's colour. Tapping a box selects its line.
 */
function BoxedPhoto({ uri, image, lines, selectedId, onSelect }: { uri: string; image: { width: number; height: number }; lines: PreviewLine[]; selectedId: string | null; onSelect: (id: string) => void }) {
  const [view, setView] = useState({ width: 0, height: 0 });
  return (
    <View style={styles.fill} onLayout={(event) => setView(event.nativeEvent.layout)}>
      <StoredImage source={fileSource(uri)} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityIgnoresInvertColors />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim]} />
      {view.width > 0 && image.width > 0
        ? lines.map((line) => {
            if (!line.box) return null;
            const place = boxLayout(line.box, image, view);
            return <Box key={line.id} line={line} selected={line.id === selectedId} onPress={() => onSelect(line.id)} style={{ left: place.left - 2, top: place.top - 2, width: place.width + 4, height: Math.max(place.height + 4, 16) }} />;
          })
        : null}
    </View>
  );
}

/**
 * The bill photo above the review list: a strip as wide as the screen that
 * follows the selected line, and the full photo when it is tapped. In the full
 * photo, tapping a box shows `card` for that line so it can be compared with
 * the handwriting and fixed there.
 */
export function BillScanPreview({ uri, image, lines, selectedId, onSelect, card }: { uri: string; image: { width: number; height: number }; lines: PreviewLine[]; selectedId: string | null; onSelect: (id: string) => void; card?: (id: string, close: () => void) => ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  // The line whose card is open in the full photo; opening the photo shows none.
  const [shownId, setShownId] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const insets = useSafeAreaInsets();
  const missing = lines.filter((line) => !line.box).length;
  const close = () => { setExpanded(false); setShownId(null); };

  // The strip shows the photo at full width, moved so the selected line is in the middle.
  const height = width && image.width ? (width * image.height) / image.width : 0;
  const focus = (lines.find((line) => line.id === selectedId) ?? lines.find((line) => line.box))?.box;
  const top = height <= STRIP ? (STRIP - height) / 2 : Math.min(0, Math.max(STRIP - height, STRIP / 2 - (focus ? focus.y + focus.height / 2 : 0) * height));
  const shown = shownId && lines.some((line) => line.id === shownId) ? shownId : null;

  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel="See the full bill photo" onPress={() => setExpanded(true)} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={styles.strip}>
        {height > 0 ? (
          <View style={{ position: 'absolute', left: 0, top, width, height }}>
            <StoredImage source={fileSource(uri)} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors />
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim]} />
            {lines.map((line) => (line.box ? <Box key={line.id} line={line} selected={line.id === selectedId} style={{ left: line.box.x * width - 2, top: line.box.y * height - 2, width: line.box.width * width + 4, height: Math.max(line.box.height * height + 4, 14) }} /> : null))}
          </View>
        ) : null}
        <View style={styles.stripLabel}><Ionicons name="expand-outline" size={14} color="#FFFFFF" /><Text style={styles.stripText}>Tap to see full bill</Text></View>
      </Pressable>
      {missing ? <Text style={styles.note}>{missing} line{missing === 1 ? '' : 's'} could not be placed on the photo.</Text> : null}
      <Modal visible={expanded} animationType="fade" onRequestClose={close}>
        <View style={[styles.full, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={styles.bar}>
            <Text accessibilityRole="header" style={styles.barTitle}>Bill photo</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close bill photo" onPress={close} style={styles.close}><Ionicons name="close" size={26} color="#FFFFFF" /></Pressable>
          </View>
          <ZoomableView contentSize={image} label="bill photo">
            <BoxedPhoto uri={uri} image={image} lines={lines} selectedId={shown} onSelect={(id) => { onSelect(id); setShownId(id); }} />
          </ZoomableView>
          {shown && card ? (
            <View style={styles.cardWrap}>{card(shown, close)}</View>
          ) : (
            <View style={styles.legendWrap}>
              <View style={styles.legend}>
                {([['green', 'Read fine'], ['amber', 'Check'], ['red', 'Needs a fix']] as const).map(([tone, text]) => (
                  <View key={tone} style={styles.legendItem}><View style={[styles.dot, { backgroundColor: TONE_COLOR[tone] }]} /><Text style={styles.legendText}>{text}</Text></View>
                ))}
              </View>
              <Text style={styles.hint}>Pinch to zoom · tap a box to see what was read</Text>
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  strip: { height: STRIP, borderRadius: 12, overflow: 'hidden', backgroundColor: '#111111' },
  stripLabel: { position: 'absolute', right: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, height: 26, borderRadius: 13, backgroundColor: 'rgba(0,0,0,0.65)' },
  stripText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  dim: { backgroundColor: 'rgba(0,0,0,0.28)' },
  box: { position: 'absolute', borderRadius: 6, backgroundColor: 'rgba(255,255,255,0.22)' },
  selected: { backgroundColor: 'rgba(255,255,255,0.4)' },
  removed: { borderStyle: 'dashed', backgroundColor: 'transparent' },
  badge: { position: 'absolute', left: -8, top: -9, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  note: { color: '#737B77', marginTop: 6, fontSize: 12 },
  full: { flex: 1, backgroundColor: '#000000' },
  bar: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, minHeight: 52 },
  barTitle: { flex: 1, color: '#FFFFFF', fontWeight: '800', fontSize: 16 },
  close: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  cardWrap: { padding: 12 },
  legendWrap: { paddingVertical: 12, gap: 8, alignItems: 'center' },
  legend: { flexDirection: 'row', gap: 16 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { color: '#FFFFFF', fontSize: 12 },
  hint: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
});
