import { StoredImage } from '@/components/stored-image';
import { ZoomableView } from '@/components/zoom';
import { Ionicons } from '@/components/ui/icon';
import { boxLayout, type ReviewStatus } from '@/services/bill-scan';
import { fileSource } from '@/services/file-storage';
import type { ScanBox } from '@invento/shared';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type PreviewLine = { id: string; number: number; label: string; box: ScanBox | null; status: ReviewStatus };

export const STATUS_COLOR: Record<ReviewStatus, string> = { ready: '#22C55E', check: '#F59E0B', pick: '#EF4444', fix: '#EF4444', removed: '#9CA3AF' };

/**
 * The bill photo with a box over every line that was read, like a lens view:
 * the photo is dimmed and each line is lit and outlined in its status colour.
 * Tapping a box selects its line.
 */
function BoxedPhoto({ uri, image, lines, selectedId, onSelect, height }: { uri: string; image: { width: number; height: number }; lines: PreviewLine[]; selectedId: string | null; onSelect: (id: string) => void; height: number }) {
  const [view, setView] = useState({ width: 0, height: 0 });
  return (
    <View style={[styles.frame, { height }]} onLayout={(event) => setView(event.nativeEvent.layout)}>
      <StoredImage source={fileSource(uri)} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityIgnoresInvertColors />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim]} />
      {view.width > 0 && image.width > 0
        ? lines.map((line) => {
            if (!line.box) return null;
            const place = boxLayout(line.box, image, view);
            const selected = line.id === selectedId;
            const color = STATUS_COLOR[line.status];
            return (
              <Pressable
                key={line.id}
                accessibilityRole="button"
                accessibilityLabel={`Line ${line.number}: ${line.label}`}
                accessibilityState={{ selected }}
                onPress={() => onSelect(line.id)}
                hitSlop={4}
                style={[
                  styles.box,
                  { left: place.left - 2, top: place.top - 2, width: place.width + 4, height: Math.max(place.height + 4, 16), borderColor: color, borderWidth: selected ? 3 : 2 },
                  line.status === 'removed' && styles.removed,
                  selected && styles.selected,
                ]}
              >
                <View style={[styles.badge, { backgroundColor: color }]}>
                  <Text style={styles.badgeText}>{line.number}</Text>
                </View>
              </Pressable>
            );
          })
        : null}
    </View>
  );
}

export function BillScanPreview(props: { uri: string; image: { width: number; height: number }; lines: PreviewLine[]; selectedId: string | null; onSelect: (id: string) => void; height: number }) {
  const [expanded, setExpanded] = useState(false);
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const missing = props.lines.filter((line) => !line.box).length;
  const fullHeight = window.height - insets.top - insets.bottom - 64;
  return (
    <View>
      <BoxedPhoto {...props} />
      <Pressable accessibilityRole="button" accessibilityLabel="Enlarge bill photo" onPress={() => setExpanded(true)} style={styles.expand}>
        <Ionicons name="expand-outline" size={20} color="#FFFFFF" />
      </Pressable>
      {missing ? <Text style={styles.note}>{missing} line{missing === 1 ? '' : 's'} could not be placed on the photo.</Text> : null}
      <Modal visible={expanded} animationType="fade" onRequestClose={() => setExpanded(false)}>
        <View style={[styles.full, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <ZoomableView contentSize={props.image} label="bill photo" style={{ height: fullHeight, flex: 0 }}>
            <BoxedPhoto {...props} onSelect={(id) => { props.onSelect(id); setExpanded(false); }} height={fullHeight} />
          </ZoomableView>
          <Pressable accessibilityRole="button" onPress={() => setExpanded(false)} style={styles.close}>
            <Text style={styles.closeText}>Close · pinch to zoom · tap a box to go to its line</Text>
          </Pressable>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { width: '100%', backgroundColor: '#111111', overflow: 'hidden', borderRadius: 12 },
  dim: { backgroundColor: 'rgba(0,0,0,0.28)' },
  box: { position: 'absolute', borderRadius: 6, backgroundColor: 'rgba(255,255,255,0.22)' },
  selected: { backgroundColor: 'rgba(255,255,255,0.4)' },
  removed: { borderStyle: 'dashed', backgroundColor: 'transparent' },
  badge: { position: 'absolute', left: -8, top: -9, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  expand: { position: 'absolute', right: 8, top: 8, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.55)' },
  note: { color: '#737B77', marginTop: 6, fontSize: 12 },
  full: { flex: 1, backgroundColor: '#000000' },
  close: { minHeight: 64, alignItems: 'center', justifyContent: 'center' },
  closeText: { color: '#FFFFFF', fontWeight: '700' },
});
