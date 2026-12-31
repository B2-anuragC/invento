import { StoredImage } from '@/components/stored-image';
import { ActionButton } from '@/components/invento-ui';
import { boxLayout, moveRegion, resizeRegion } from '@/services/bill-scan';
import { fileSource } from '@/services/file-storage';
import { formatDate, formatMoney } from '@/services/format';
import { paddedRegion, type BillsOnPhoto, type FoundBill, type ScanBox } from '@invento/shared';
import { useEffect, useRef, useState } from 'react';
import { PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';

const CORNERS = ['tl', 'tr', 'bl', 'br'] as const;
type Corner = (typeof CORNERS)[number];
const HANDLE = 44;

const describe = (bill: FoundBill) => [bill.date ? formatDate(bill.date) : null, bill.items ? `${bill.items} item${bill.items === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');

/**
 * A rectangle the person drags over the bill to read when the outlines are
 * wrong: drag inside to move it, drag a corner to resize it.
 */
function MarkedArea({ value, onChange, shown }: { value: ScanBox; onChange: (next: ScanBox) => void; shown: { left: number; top: number; width: number; height: number } }) {
  // Gestures outlive renders: they read the latest rectangle and photo size from here.
  const latest = useRef({ value, onChange, shown });
  useEffect(() => { latest.current = { value, onChange, shown }; });
  const start = useRef(value);
  // The refs are only read when a finger moves, never while rendering.
  // eslint-disable-next-line react-hooks/refs
  const [responders] = useState(() => {
    const make = (edit: (from: ScanBox, dx: number, dy: number) => ScanBox) => PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => { start.current = latest.current.value; },
      onPanResponderMove: (_event, gesture) => {
        const { shown: photo, onChange: change } = latest.current;
        if (photo.width > 0 && photo.height > 0) change(edit(start.current, gesture.dx / photo.width, gesture.dy / photo.height));
      },
    });
    return { body: make(moveRegion), ...Object.fromEntries(CORNERS.map((corner) => [corner, make((from, dx, dy) => resizeRegion(from, corner, dx, dy))])) } as Record<'body' | Corner, ReturnType<typeof PanResponder.create>>;
  });
  const left = shown.left + value.x * shown.width;
  const top = shown.top + value.y * shown.height;
  const width = value.width * shown.width;
  const height = value.height * shown.height;
  return (
    <>
      <View accessibilityLabel="Marked part of the photo. Drag to move it." {...responders.body.panHandlers} style={[styles.marked, { left, top, width, height }]} />
      {CORNERS.map((corner) => (
        <View
          key={corner}
          accessibilityLabel={`Drag to resize: ${corner === 'tl' ? 'top left' : corner === 'tr' ? 'top right' : corner === 'bl' ? 'bottom left' : 'bottom right'} corner`}
          {...responders[corner].panHandlers}
          style={[styles.handle, { left: left + (corner === 'tl' || corner === 'bl' ? 0 : width) - HANDLE / 2, top: top + (corner === 'tl' || corner === 'tr' ? 0 : height) - HANDLE / 2 }]}
        >
          <View style={styles.handleDot} />
        </View>
      ))}
    </>
  );
}

/**
 * The step before a bill is read, when the photo holds more than one: every
 * bill found is outlined and the person taps the one to scan. If the outlines
 * are wrong they mark the bill themselves, or have the whole photo read.
 */
export function BillChooser({ found, uri, onScan, onRetake }: { found: BillsOnPhoto; uri: string; onScan: (region: ScanBox | undefined) => void; onRetake: () => void }) {
  const [view, setView] = useState({ width: 0, height: 0 });
  const [chosen, setChosen] = useState<string | null>(null);
  const [marking, setMarking] = useState<ScanBox | null>(null);
  const ready = view.width > 0 && found.image.width > 0;
  const shown = ready ? boxLayout({ x: 0, y: 0, width: 1, height: 1 }, found.image, view) : { left: 0, top: 0, width: 0, height: 0 };
  const bill = found.bills.find((entry) => entry.id === chosen);
  const number = bill ? found.bills.indexOf(bill) + 1 : 0;
  return (
    <View style={styles.fill}>
      <Text accessibilityRole="header" style={styles.heading}>{marking ? 'Mark the bill to scan' : `${found.bills.length} bills found on this page`}</Text>
      <Text style={styles.hint}>{marking ? 'Drag the corners so the rectangle covers one whole bill.' : bill ? 'Only this bill will be read.' : 'Tap the bill you want to scan.'}</Text>
      <View style={styles.photo} onLayout={(event) => setView(event.nativeEvent.layout)}>
        <StoredImage source={fileSource(uri)} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityIgnoresInvertColors />
        {ready && !marking ? found.bills.map((entry, index) => {
          const place = boxLayout(entry.box, found.image, view);
          const on = entry.id === chosen;
          return (
            <Pressable
              key={entry.id}
              accessibilityRole="button"
              accessibilityLabel={`Bill ${index + 1}${entry.customerName ? `, ${entry.customerName}` : ''}${entry.total ? `, total ${formatMoney(Number(entry.total))}` : ''}`}
              accessibilityState={{ selected: on }}
              onPress={() => setChosen(on ? null : entry.id)}
              style={[styles.bill, { left: place.left, top: place.top, width: place.width, height: place.height }, on && styles.billOn, chosen && !on ? styles.billOff : null]}
            >
              <View style={[styles.tag, place.top < 26 && styles.tagInside, on && styles.tagOn]}><Text style={styles.tagText}>Bill {index + 1}</Text></View>
            </Pressable>
          );
        }) : null}
        {ready && marking ? <MarkedArea value={marking} onChange={setMarking} shown={shown} /> : null}
      </View>
      {marking ? (
        <View style={styles.footer}>
          <View style={styles.buttons}>
            <View style={styles.small}><ActionButton fullWidth variant="secondary" title="Back" onPress={() => setMarking(null)} /></View>
            <View style={styles.large}><ActionButton fullWidth title="Scan this part" onPress={() => onScan(marking)} /></View>
          </View>
        </View>
      ) : bill ? (
        <View style={styles.footer}>
          <View style={styles.row}>
            <Text numberOfLines={1} style={[styles.name, styles.fill]}>Bill {number}{bill.customerName ? ` · ${bill.customerName}` : ''}</Text>
            {bill.total ? <Text style={styles.name}>{formatMoney(Number(bill.total))}</Text> : null}
          </View>
          {describe(bill) ? <Text style={styles.meta}>{describe(bill)}</Text> : null}
          <View style={styles.buttons}>
            <View style={styles.small}><ActionButton fullWidth variant="secondary" title="Pick another" onPress={() => setChosen(null)} /></View>
            <View style={styles.large}><ActionButton fullWidth title="Scan this bill" onPress={() => onScan(paddedRegion(bill.box))} /></View>
          </View>
        </View>
      ) : (
        <View style={styles.footer}>
          <Pressable accessibilityRole="button" onPress={() => setMarking({ x: 0.1, y: 0.25, width: 0.8, height: 0.5 })} style={styles.link}><Text style={styles.green}>Boxes not right? Mark the bill myself</Text></Pressable>
          <View style={styles.row}>
            <Pressable accessibilityRole="button" onPress={() => onScan(undefined)} style={[styles.link, styles.fill]}><Text style={styles.green}>It is all one bill: scan the whole photo</Text></Pressable>
            <Pressable accessibilityRole="button" onPress={onRetake} style={styles.link}><Text style={styles.green}>Retake</Text></Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  heading: { paddingHorizontal: 16, fontSize: 17, fontWeight: '800', color: '#24332A' },
  hint: { paddingHorizontal: 16, paddingBottom: 8, color: '#737B77' },
  photo: { flex: 1, marginHorizontal: 12, borderRadius: 12, overflow: 'hidden', backgroundColor: '#111111' },
  bill: { position: 'absolute', borderWidth: 3, borderColor: '#3B82F6', borderRadius: 8, backgroundColor: 'rgba(59,130,246,0.10)' },
  billOn: { borderColor: '#22C55E', borderWidth: 4, backgroundColor: 'rgba(255,255,255,0.18)' },
  billOff: { borderColor: '#9CA3AF', backgroundColor: 'rgba(0,0,0,0.45)' },
  // Sits on top of the outline, so it does not cover the name written on the bill.
  tag: { position: 'absolute', left: -3, top: -22, paddingHorizontal: 8, height: 22, borderTopLeftRadius: 8, borderTopRightRadius: 8, justifyContent: 'center', backgroundColor: '#3B82F6' },
  tagInside: { top: -3, borderRadius: 8 },
  tagOn: { backgroundColor: '#16A34A' },
  tagText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12 },
  marked: { position: 'absolute', borderWidth: 3, borderColor: '#22C55E', borderRadius: 6, backgroundColor: 'rgba(255,255,255,0.18)' },
  handle: { position: 'absolute', width: HANDLE, height: HANDLE, alignItems: 'center', justifyContent: 'center' },
  handleDot: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#FFFFFF', borderWidth: 4, borderColor: '#16A34A' },
  footer: { padding: 16, gap: 6, backgroundColor: '#FFFFFF', borderTopWidth: 1, borderTopColor: '#E5EAE7' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 6 },
  small: { flex: 1 },
  large: { flex: 2 },
  name: { fontSize: 16, fontWeight: '800', color: '#24332A' },
  meta: { color: '#737B77' },
  link: { minHeight: 44, justifyContent: 'center' },
  green: { color: '#176B50', fontWeight: '700' },
});
