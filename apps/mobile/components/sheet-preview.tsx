import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { readBase64 } from '@/services/gallery-share';
import { PinchZoomArea } from '@/components/zoom';
import * as FileSystem from 'expo-file-system/legacy';
import { columnLetter, previewSheets, PREVIEW_MAX_COLUMNS, PREVIEW_MAX_ROWS, SheetTooLargeError, tooLargeToPreview, type PreviewSheet } from '@/services/sheet-preview';

const COLUMN_WIDTH = 120;
const NUMBER_WIDTH = 44;
const ROW_HEIGHT = 34;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.5;

/** A read-only spreadsheet (Excel or CSV): a tab per sheet and its cells in a grid. */
export function SheetPreview({ uri, mimeType }: { uri: string; mimeType: string }) {
  const [sheets, setSheets] = useState<PreviewSheet[] | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        // Big files are refused before they are read into memory, decoded or unzipped.
        const info = await FileSystem.getInfoAsync(uri).catch(() => null);
        if (info?.exists && tooLargeToPreview(info.size)) throw new SheetTooLargeError();
        const base64 = await readBase64(uri);
        // Let the spinner draw before the (synchronous) parse.
        await new Promise((resolve) => setTimeout(resolve, 30));
        const result = await previewSheets(base64, mimeType === 'text/csv' ? 'csv' : 'excel');
        if (active) setSheets(result);
      } catch (cause) {
        if (active) setError(cause instanceof SheetTooLargeError
          ? 'This spreadsheet is too large to preview on the phone (over 5 MB). Open it in Google Drive or share it to another app.'
          : 'This spreadsheet could not be read. It may be damaged or password protected.');
      }
    })();
    return () => { active = false; };
  }, [uri, mimeType]);

  const sheet = sheets?.[selected];
  // Zoom lays the grid out bigger or smaller, so it stays sharp and scrolls as usual.
  const size = useMemo(() => ({
    column: { width: COLUMN_WIDTH * zoom, paddingHorizontal: 6 * zoom },
    number: { width: NUMBER_WIDTH * zoom },
    row: { height: ROW_HEIGHT * zoom },
    head: { fontSize: 12 * zoom },
    text: { fontSize: 13 * zoom },
  }), [zoom]);
  const tableWidth = (NUMBER_WIDTH + (sheet?.columns ?? 0) * COLUMN_WIDTH) * zoom;
  const header = useMemo(() => Array.from({ length: sheet?.columns ?? 0 }, (_, index) => columnLetter(index)), [sheet?.columns]);

  if (error) return <View style={styles.center}><Text accessibilityRole="alert" style={styles.meta}>{error}</Text></View>;
  if (!sheets) return <View style={styles.center}><ActivityIndicator color="#176B50" /></View>;
  if (!sheet || !sheet.rows.length) return <View style={styles.center}><Text style={styles.meta}>This sheet is empty.</Text></View>;

  return (
    <View style={styles.fill}>
      {sheets.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabs} contentContainerStyle={styles.tabsContent}>
          {sheets.map((item, index) => (
            <Pressable key={`${item.name}-${index}`} accessibilityRole="tab" accessibilityState={{ selected: index === selected }} onPress={() => setSelected(index)} style={[styles.tab, index === selected && styles.tabActive]}>
              <Text style={[styles.tabText, index === selected && styles.tabTextActive]} numberOfLines={1}>{item.name}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {sheet.truncated ? (
        <Text style={styles.note}>
          Showing the first {Math.min(sheet.totalRows, PREVIEW_MAX_ROWS)} rows and {Math.min(sheet.totalColumns, PREVIEW_MAX_COLUMNS)} columns. Open in Google Drive to see everything.
        </Text>
      ) : null}
      <PinchZoomArea zoom={zoom} min={MIN_ZOOM} max={MAX_ZOOM} step={0.25} onZoom={setZoom} label="sheet">
        <ScrollView horizontal bounces={false} style={styles.fill}>
          <View style={{ width: tableWidth }}>
            <View style={[styles.row, size.row, styles.headRow]}>
              <View style={[styles.cell, size.column, styles.numberCell, size.number]} />
              {header.map((label) => <View key={label} style={[styles.cell, size.column, styles.headCell]}><Text style={[styles.headText, size.head]}>{label}</Text></View>)}
            </View>
            <FlatList
              data={sheet.rows}
              keyExtractor={(_, index) => String(index)}
              initialNumToRender={30}
              windowSize={9}
              extraData={zoom}
              getItemLayout={(_, index) => ({ length: ROW_HEIGHT * zoom, offset: ROW_HEIGHT * zoom * index, index })}
              ListFooterComponent={<View style={styles.footer} />}
              renderItem={({ item, index }) => (
                <View style={[styles.row, size.row, index === 0 && styles.firstRow]}>
                  <View style={[styles.cell, size.column, styles.numberCell, size.number]}><Text style={[styles.headText, size.head]}>{index + 1}</Text></View>
                  {item.map((value, column) => <View key={column} style={[styles.cell, size.column]}><Text numberOfLines={1} style={[styles.cellText, size.text, index === 0 && styles.bold]}>{value}</Text></View>)}
                </View>
              )}
            />
          </View>
        </ScrollView>
      </PinchZoomArea>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#FFFFFF' },
  meta: { color: '#6B7280', fontSize: 14, textAlign: 'center' },
  tabs: { flexGrow: 0, backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#E2E2E2' },
  tabsContent: { paddingHorizontal: 8, gap: 4 },
  tab: { paddingHorizontal: 14, minHeight: 44, justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: 'transparent', maxWidth: 180 },
  tabActive: { borderBottomColor: '#176B50' },
  tabText: { color: '#6B7280', fontWeight: '600' },
  tabTextActive: { color: '#176B50' },
  note: { backgroundColor: '#FFF7E6', color: '#7A4B00', fontSize: 12, paddingHorizontal: 12, paddingVertical: 8 },
  row: { flexDirection: 'row', height: ROW_HEIGHT, backgroundColor: '#FFFFFF' },
  headRow: { backgroundColor: '#F1F3F2' },
  firstRow: { backgroundColor: '#F8FAF9' },
  cell: { width: COLUMN_WIDTH, borderRightWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#D5DAD7', justifyContent: 'center', paddingHorizontal: 6 },
  numberCell: { width: NUMBER_WIDTH, alignItems: 'center', backgroundColor: '#F1F3F2' },
  headCell: { alignItems: 'center' },
  headText: { color: '#6B7280', fontSize: 12, fontWeight: '600' },
  cellText: { color: '#111827', fontSize: 13 },
  bold: { fontWeight: '700' },
  // Room under the last row for the zoom buttons.
  footer: { height: 64 },
});
