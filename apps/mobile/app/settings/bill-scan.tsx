import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { Ionicons } from '@/components/ui/icon';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { AppScreen, appColors, ConfirmationDialog } from '@/components/invento-ui';
import { ScreenHeading } from '@/components/screen-heading';
import { FormError } from '@/components/form-error';
import { ScanKeySheet } from '@/components/scan-key-sheet';
import { formatDateTime } from '@/services/format';
import { DEFAULT_BILL_SCAN_SETTINGS, loadBillScanSettings, onDeviceScanAvailable, saveBillScanSettings, type BillScanSettings } from '@/services/bill-scan-settings';
import { allUsageTotals, defaultModel, emptyBook, keyStatus, keyTitle, moveKey, statusText, usageTotals, type KeyStatus, type ScanKey, type UsageBook } from '@/services/scan-keys-core';
import { forgetMissingScanKeys, loadScanUsage, unblockScanKey } from '@/services/scan-usage';

const STATUS_COLOR: Record<KeyStatus, string> = { inUse: '#176B50', next: '#5F6763', inactive: '#8A918D', limit: '#B45309', rejected: '#A74737' };

export default function BillScanSettingsScreen() {
  const [settings, setSettings] = useState<BillScanSettings>(DEFAULT_BILL_SCAN_SETTINGS);
  const [book, setBook] = useState<UsageBook>(emptyBook);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [ordering, setOrdering] = useState(false);
  // The key open in the panel; `isNew` until it has been saved once.
  const [open, setOpen] = useState<{ key: ScanKey; isNew: boolean } | null>(null);
  const [deleting, setDeleting] = useState<ScanKey | null>(null);

  // Usage changes while scanning, so the figures are read again each time the screen is shown.
  useFocusEffect(useCallback(() => {
    let active = true;
    void Promise.all([loadBillScanSettings(), loadScanUsage()])
      .then(([loaded, usage]) => { if (active) { setSettings(loaded); setBook(usage); setNow(Date.now()); } })
      .catch(() => { if (active) setError('Could not load the bill scan settings.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []));

  /** Saves at once: there is no separate Save step on this screen. */
  const persist = async (next: BillScanSettings): Promise<boolean> => {
    setSaving(true); setError('');
    try {
      const saved = await saveBillScanSettings(next);
      setSettings(saved);
      setBook(await forgetMissingScanKeys(saved.keys));
      setNow(Date.now());
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the settings.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveKey = async (key: ScanKey) => {
    const before = settings.keys.find((entry) => entry.id === key.id);
    const keys = before ? settings.keys.map((entry) => (entry.id === key.id ? key : entry)) : [...settings.keys, key];
    // The first key switches phone scanning on: that is why it was added.
    const saved = await saveBillScanSettings({ onDevice: settings.onDevice || settings.keys.length === 0, keys });
    setSettings(saved);
    // A changed key or model deserves a fresh try.
    if (before && (before.apiKey !== key.apiKey || before.model !== key.model)) setBook(await unblockScanKey(key.id));
    setNow(Date.now());
    setOpen(null);
  };

  const retry = async (key: ScanKey) => { setBook(await unblockScanKey(key.id)); setNow(Date.now()); setOpen(null); };
  const remove = async () => {
    if (!deleting) return;
    const key = deleting;
    setDeleting(null); setOpen(null);
    await persist({ ...settings, keys: settings.keys.filter((entry) => entry.id !== key.id) });
  };
  const addKey = () => setOpen({ isNew: true, key: { id: randomUUID(), provider: 'gemini', name: '', apiKey: '', model: defaultModel('gemini'), enabled: true } });

  if (!onDeviceScanAvailable) {
    return <AppScreen><ScrollView contentContainerStyle={styles.content}>
      <ScreenHeading title="Bill scan" subtitle="How bill photos are read" />
      <Text style={styles.body}>Reading bills on the device with your own API keys is available in the Android and iOS apps. On the web, bills are read by the Invento server.</Text>
    </ScrollView></AppScreen>;
  }

  const { keys } = settings;
  const totals = allUsageTotals(book, keys, now);
  const anyActive = keys.some((key) => key.enabled);
  const busy = loading || saving;
  return (
    <AppScreen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ScreenHeading title="Bill scan" subtitle="API keys and usage on this phone" />

        <View style={styles.card}>
          <View style={styles.switchRow}>
            <View style={styles.fill}>
              <Text style={styles.label}>Scan on this phone with my keys</Text>
              <Text style={styles.meta}>{!settings.onDevice ? 'Off: bill photos are read by the Invento server.' : anyActive ? 'The phone sends each bill photo straight to the provider with your key. Works in guest mode too.' : 'No key is active, so bill photos are read by the Invento server.'}</Text>
            </View>
            <Switch accessibilityLabel="Scan on this phone with my keys" value={settings.onDevice} onValueChange={(onDevice) => void persist({ ...settings, onDevice })} disabled={busy} />
          </View>
        </View>

        <View style={styles.headingRow}>
          <Text accessibilityRole="header" style={styles.heading}>API keys</Text>
          {keys.length ? <Text style={styles.meta}>Today {totals.today} · This month {totals.month} scans</Text> : null}
        </View>

        {keys.length ? (
          <View style={styles.card}>
            {keys.map((key, index) => {
              const status = keyStatus(key, keys, book.blocks, now);
              const today = usageTotals(book.usage[key.id], now).today.scans;
              return (
                <View key={key.id} style={[styles.keyRow, index > 0 && styles.divider]}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`${keyTitle(key)}, ${statusText(status, book.blocks[key.id], (time) => formatDateTime(new Date(time)))}, ${today} scans today. Open to change.`} onPress={() => setOpen({ key, isNew: false })} disabled={busy} style={[styles.keyMain, !key.enabled && styles.faded]}>
                    <View style={styles.number}><Text style={styles.numberText}>{index + 1}</Text></View>
                    <View style={styles.fill}>
                      <Text numberOfLines={1} style={styles.keyName}>{keyTitle(key)}</Text>
                      <Text numberOfLines={1} style={[styles.status, { color: STATUS_COLOR[status] }]}>{statusText(status, book.blocks[key.id], (time) => formatDateTime(new Date(time)))}</Text>
                    </View>
                    <Text style={styles.today}>{today} today</Text>
                  </Pressable>
                  {ordering ? (
                    <View style={styles.arrows}>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Move ${key.name} up`} disabled={busy || index === 0} onPress={() => void persist({ ...settings, keys: moveKey(keys, key.id, -1) })} style={[styles.arrow, index === 0 && styles.faded]}><Ionicons name="arrow-up" size={20} color="#176B50" /></Pressable>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Move ${key.name} down`} disabled={busy || index === keys.length - 1} onPress={() => void persist({ ...settings, keys: moveKey(keys, key.id, 1) })} style={[styles.arrow, index === keys.length - 1 && styles.faded]}><Ionicons name="arrow-down" size={20} color="#176B50" /></Pressable>
                    </View>
                  ) : (
                    <Switch accessibilityLabel={`${key.name} active`} value={key.enabled} disabled={busy} onValueChange={(enabled) => void persist({ ...settings, keys: keys.map((entry) => (entry.id === key.id ? { ...entry, enabled } : entry)) })} />
                  )}
                </View>
              );
            })}
          </View>
        ) : (
          <View style={styles.card}><Text style={styles.body}>{loading ? 'Loading…' : 'No API keys yet. Add a Gemini or Claude key to read bills on this phone.'}</Text></View>
        )}

        <View style={styles.buttons}>
          <Pressable accessibilityRole="button" onPress={addKey} disabled={busy} style={[styles.outline, styles.fill]}><Text style={styles.green}>+ Add API key</Text></Pressable>
          {keys.length > 1 ? <Pressable accessibilityRole="button" onPress={() => setOrdering((value) => !value)} disabled={busy} style={styles.outline}><Text style={styles.green}>{ordering ? 'Done' : 'Change order'}</Text></Pressable> : null}
        </View>
        <FormError message={error} />

        <Text style={styles.meta}>Keys are tried from the top. When a key’s limit is reached, or it is not accepted, the next active key reads the bill.</Text>
        <Text style={styles.meta}>The figures count what Invento on this phone did with each key. Another phone, or use outside Invento, is not counted.</Text>
        <Text style={styles.meta}>With Gemini’s free tier, Google may use what you send to improve its products, so avoid bills with customers’ personal details.</Text>
      </ScrollView>

      {open ? (
        <ScanKeySheet
          key={open.key.id}
          initial={open.key}
          isNew={open.isNew}
          others={keys.filter((entry) => entry.id !== open.key.id)}
          usage={book.usage[open.key.id]}
          status={open.isNew ? 'next' : keyStatus(open.key, keys, book.blocks, now)}
          block={book.blocks[open.key.id]}
          now={now}
          onSave={saveKey}
          onDelete={() => setDeleting(open.key)}
          onRetry={() => void retry(open.key)}
          onClose={() => setOpen(null)}
        />
      ) : null}
      <ConfirmationDialog
        visible={!!deleting}
        title="Delete this API key?"
        message={deleting ? `${keyTitle(deleting)} and its usage figures are removed from this phone. The key itself still works elsewhere.` : ''}
        confirmLabel="Delete key"
        cancelLabel="Keep it"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => void remove()}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 14 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#E4E7E5', paddingHorizontal: 16, paddingVertical: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headingRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginTop: 4 },
  heading: { fontSize: 16, fontWeight: '800', color: appColors.text },
  fill: { flex: 1 },
  label: { fontSize: 15, fontWeight: '700', color: appColors.text },
  body: { fontSize: 15, color: appColors.text, lineHeight: 22 },
  meta: { fontSize: 13, color: '#5F6763', lineHeight: 19 },
  keyRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 60 },
  divider: { borderTopWidth: 1, borderTopColor: '#EEF1EF' },
  keyMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  faded: { opacity: 0.45 },
  number: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#E7F2ED' },
  numberText: { fontSize: 13, fontWeight: '800', color: '#176B50' },
  keyName: { fontSize: 15, fontWeight: '700', color: appColors.text },
  status: { fontSize: 13, fontWeight: '600', marginTop: 2 },
  today: { fontSize: 13, fontWeight: '700', color: '#43554B' },
  arrows: { flexDirection: 'row', gap: 4 },
  arrow: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: '#CFDFD5' },
  buttons: { flexDirection: 'row', gap: 10 },
  outline: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: '#CFDFD5', backgroundColor: '#FFFFFF' },
  green: { color: '#176B50', fontWeight: '700', fontSize: 14 },
});
