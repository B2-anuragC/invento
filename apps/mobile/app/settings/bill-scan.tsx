import { useEffect, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { AppScreen, ActionButton, appColors } from '@/components/invento-ui';
import { ScreenHeading } from '@/components/screen-heading';
import { FormError } from '@/components/form-error';
import { DEFAULT_GEMINI_MODEL } from '@invento/shared';
import { billScanSettingsError, DEFAULT_BILL_SCAN_SETTINGS, loadBillScanSettings, onDeviceScanAvailable, saveBillScanSettings, type BillScanSettings } from '@/services/bill-scan-settings';

export default function BillScanSettingsScreen() {
  const [settings, setSettings] = useState<BillScanSettings>(DEFAULT_BILL_SCAN_SETTINGS);
  const [saved, setSaved] = useState<BillScanSettings>(DEFAULT_BILL_SCAN_SETTINGS);
  const [showKey, setShowKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    void loadBillScanSettings().then((value) => { setSettings(value); setSaved(value); }).catch(() => setError('Could not load the bill scan settings.')).finally(() => setLoading(false));
  }, []);

  const change = (next: Partial<BillScanSettings>) => { setSettings((current) => ({ ...current, ...next })); setNotice(''); setError(''); };
  const changed = settings.onDevice !== saved.onDevice || settings.geminiApiKey !== saved.geminiApiKey || settings.geminiModel !== saved.geminiModel;

  const save = async () => {
    const problem = billScanSettingsError(settings);
    if (problem) { setError(problem); return; }
    setSaving(true); setError('');
    try {
      const next = await saveBillScanSettings(settings);
      setSettings(next); setSaved(next);
      setNotice(next.onDevice ? 'Saved. Bills are now read on this phone with Gemini.' : 'Saved. Bills are read by the Invento server.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the settings.');
    } finally {
      setSaving(false);
    }
  };

  if (!onDeviceScanAvailable) {
    return <AppScreen><ScrollView contentContainerStyle={styles.content}>
      <ScreenHeading title="Bill scan" subtitle="How bill photos are read" />
      <Text style={styles.body}>Reading bills on the device with your own Gemini key is available in the Android and iOS apps. On the web, bills are read by the Invento server.</Text>
    </ScrollView></AppScreen>;
  }

  return (
    <AppScreen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ScreenHeading title="Bill scan" subtitle="How bill photos are read on this phone" />

        <View style={styles.card}>
          <View style={styles.switchRow}>
            <View style={styles.fill}>
              <Text style={styles.label}>Scan on this phone with Gemini</Text>
              <Text style={styles.meta}>{settings.onDevice ? 'The phone sends each bill photo straight to Google Gemini with your key. Works in guest mode too.' : 'Off: bill photos are read by the Invento server, as before.'}</Text>
            </View>
            <Switch accessibilityLabel="Scan on this phone with Gemini" value={settings.onDevice} onValueChange={(onDevice) => change({ onDevice })} disabled={loading || saving} />
          </View>
        </View>

        <View style={styles.card}>
          <Text nativeID="gemini-key-label" style={styles.label}>Gemini API key</Text>
          <View style={styles.keyRow}>
            <TextInput
              accessibilityLabelledBy="gemini-key-label"
              accessibilityLabel="Gemini API key"
              value={settings.geminiApiKey}
              onChangeText={(geminiApiKey) => change({ geminiApiKey })}
              placeholder="Paste your key from Google AI Studio"
              secureTextEntry={!showKey}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!loading && !saving}
              style={[styles.input, styles.fill]}
            />
            <Pressable accessibilityRole="button" accessibilityLabel={showKey ? 'Hide API key' : 'Show API key'} onPress={() => setShowKey((value) => !value)} style={styles.show}>
              <Text style={styles.green}>{showKey ? 'Hide' : 'Show'}</Text>
            </Pressable>
          </View>
          <Text style={styles.meta}>Kept in this phone’s secure storage and never sent to Invento. </Text>
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL('https://aistudio.google.com/apikey')}><Text style={styles.green}>Get a free key in Google AI Studio</Text></Pressable>

          <Text nativeID="gemini-model-label" style={[styles.label, styles.spaced]}>Gemini model</Text>
          <TextInput
            accessibilityLabelledBy="gemini-model-label"
            accessibilityLabel="Gemini model"
            value={settings.geminiModel}
            onChangeText={(geminiModel) => change({ geminiModel })}
            placeholder={DEFAULT_GEMINI_MODEL}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!loading && !saving}
            style={styles.input}
          />
          <Text style={styles.meta}>Default: {DEFAULT_GEMINI_MODEL}. Use a model name listed in Google AI Studio.</Text>
        </View>

        <Text style={styles.meta}>With Gemini’s free tier, Google may use what you send to improve its products, so avoid bills with customers’ personal details.</Text>
        <FormError message={error} />
        {notice ? <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text> : null}
        <ActionButton title={saving ? 'Saving…' : 'Save'} onPress={() => void save()} disabled={loading || saving || !changed} />
      </ScrollView>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 14 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#E4E7E5', padding: 16, gap: 8 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  keyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  label: { fontSize: 15, fontWeight: '700', color: appColors.text },
  spaced: { marginTop: 10 },
  body: { fontSize: 15, color: appColors.text, lineHeight: 22 },
  meta: { fontSize: 13, color: '#5F6763', lineHeight: 19 },
  input: { borderWidth: 1, borderColor: '#D5DAD7', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: appColors.text, backgroundColor: '#F8FAF9' },
  show: { paddingHorizontal: 10, paddingVertical: 10 },
  green: { color: '#176B50', fontWeight: '700', fontSize: 14 },
  notice: { color: '#176B50', fontSize: 14, fontWeight: '600' },
});
