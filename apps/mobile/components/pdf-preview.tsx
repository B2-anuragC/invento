import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, PixelRatio, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Image } from 'expo-image';
import { pdfPageCount, renderPdfPage } from '@/services/gallery-share';

const A4 = 1 / 1.414;

/** A read-only PDF: its pages drawn as pictures, one under another. */
export function PdfPreview({ uri, name }: { uri: string; name: string }) {
  const [pages, setPages] = useState<number | null>(null);
  const [error, setError] = useState('');
  const { width } = useWindowDimensions();
  useEffect(() => {
    let active = true;
    setPages(null); setError('');
    pdfPageCount(uri).then((count) => { if (active) setPages(count); }).catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : 'This PDF could not be opened.'); });
    return () => { active = false; };
  }, [uri]);

  if (error) return <View style={styles.center}><Text accessibilityRole="alert" style={styles.light}>{error}</Text></View>;
  if (pages === null) return <View style={styles.center}><ActivityIndicator color="#FFFFFF" /></View>;
  const pageWidth = width - 16;
  const pixels = Math.min(1600, Math.round(pageWidth * Math.min(PixelRatio.get(), 2.5)));
  return (
    <FlatList
      data={Array.from({ length: pages }, (_, index) => index)}
      keyExtractor={(index) => String(index)}
      contentContainerStyle={styles.list}
      initialNumToRender={2}
      windowSize={5}
      ListHeaderComponent={<Text style={styles.light}>{name} · {pages} page{pages === 1 ? '' : 's'}</Text>}
      renderItem={({ item }) => <PdfPage uri={uri} index={item} pages={pages} width={pageWidth} pixels={pixels} />}
    />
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
  list: { padding: 8, gap: 8, alignItems: 'center' },
  page: { backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  light: { color: '#C9CFCC', fontSize: 13, textAlign: 'center', paddingVertical: 4 },
  dark: { color: '#6B7280', fontSize: 13 },
});
