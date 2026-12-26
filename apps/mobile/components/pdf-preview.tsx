import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, PixelRatio, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Image } from 'expo-image';
import { pdfPageCount, renderPdfPage } from '@/services/gallery-share';
import { PinchZoomArea } from '@/components/zoom';

const A4 = 1 / 1.414;
const MAX_ZOOM = 4;

// The native module's errors carry a code; its message wraps ours in
// "Call to function … has been rejected", which is not for people.
const PDF_ERRORS: Record<string, string> = {
  ERR_PDF_LOCKED: 'This PDF is password protected. Open it in Google Drive instead.',
  ERR_FILE_MISSING: 'The file is not on this phone. Go back and open it again.',
};
function pdfErrorMessage(cause: unknown): string {
  const code = typeof cause === 'object' && cause && 'code' in cause ? String((cause as { code: unknown }).code) : '';
  return PDF_ERRORS[code] ?? 'This PDF could not be opened. It may be damaged; open it in Google Drive instead.';
}

/** A read-only PDF: its pages drawn as pictures, one under another. */
export function PdfPreview({ uri, name }: { uri: string; name: string }) {
  const [pages, setPages] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const { width } = useWindowDimensions();
  useEffect(() => {
    let active = true;
    pdfPageCount(uri).then((count) => { if (active) setPages(count); }).catch((cause) => { if (active) setError(pdfErrorMessage(cause)); });
    return () => { active = false; };
  }, [uri]);

  if (error) return <View style={styles.center}><Text accessibilityRole="alert" style={styles.light}>{error}</Text></View>;
  if (pages === null) return <View style={styles.center}><ActivityIndicator color="#FFFFFF" /></View>;
  const pageWidth = Math.round((width - 16) * zoom);
  // Drawn sharper as the zoom grows, in steps so each step is drawn once.
  const pixels = Math.min(2400, Math.round((pageWidth * Math.min(PixelRatio.get(), 2.5)) / 200) * 200);
  return (
    <PinchZoomArea zoom={zoom} min={1} max={MAX_ZOOM} onZoom={setZoom} label="PDF">
      <ScrollView horizontal bounces={false} contentContainerStyle={styles.wide} showsHorizontalScrollIndicator={zoom > 1}>
        <FlatList
          data={Array.from({ length: pages }, (_, index) => index)}
          keyExtractor={(index) => String(index)}
          style={{ width: pageWidth + 16 }}
          contentContainerStyle={styles.list}
          initialNumToRender={2}
          windowSize={5}
          ListHeaderComponent={<Text style={styles.light}>{name} · {pages} page{pages === 1 ? '' : 's'}</Text>}
          ListFooterComponent={<View style={styles.footer} />}
          renderItem={({ item }) => <PdfPage uri={uri} index={item} pages={pages} width={pageWidth} pixels={pixels} />}
        />
      </ScrollView>
    </PinchZoomArea>
  );
}

function PdfPage({ uri, index, pages, width, pixels }: { uri: string; index: number; pages: number; width: number; pixels: number }) {
  const [image, setImage] = useState<string | null>(null);
  const [ratio, setRatio] = useState(A4);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    renderPdfPage(uri, index, pixels).then((page) => { if (mounted.current) setImage(page); }).catch(() => { if (mounted.current) setFailed(true); });
    return () => { mounted.current = false; };
  }, [uri, index, pixels]);
  return (
    <View accessible accessibilityLabel={`Page ${index + 1} of ${pages}`} style={[styles.page, { width, height: width / ratio }]}>
      {image ? (
        <Image source={{ uri: image }} style={StyleSheet.absoluteFill} contentFit="contain" onLoad={(event) => { const { width: w, height: h } = event.source; if (w && h) setRatio(w / h); }} />
      ) : failed ? <Text style={styles.dark}>Page {index + 1} could not be shown.</Text> : <ActivityIndicator color="#176B50" />}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  wide: { flexGrow: 1, justifyContent: 'center' },
  list: { padding: 8, gap: 8, alignItems: 'center' },
  // Room under the last page for the zoom buttons.
  footer: { height: 56 },
  page: { backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  light: { color: '#C9CFCC', fontSize: 13, textAlign: 'center', paddingVertical: 4 },
  dark: { color: '#6B7280', fontSize: 13 },
});
