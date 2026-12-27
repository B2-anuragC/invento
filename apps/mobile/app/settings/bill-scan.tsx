import { useEffect, useRef, useState } from 'react';
import { useNavigation, usePreventRemove } from 'expo-router/react-navigation';
import { Linking, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { AppScreen, ActionButton, appColors, ConfirmationDialog } from '@/components/invento-ui';
import { ScreenHeading } from '@/components/screen-heading';
import { FormError } from '@/components/form-error';
import { DEFAULT_GEMINI_MODEL } from '@invento/shared';
import { testGeminiKey } from '@/services/gemini-scan';
import { billScanSettingsError, DEFAULT_BILL_SCAN_SETTINGS, GEMINI_MODEL_CHOICES, isKnownGeminiModel, loadBillScanSettings, onDeviceScanAvailable, saveBillScanSettings, type BillScanSettings } from '@/services/bill-scan-settings';

export default function BillScanSettingsScreen() {
  const [settings, setSettings] = useState<BillScanSettings>(DEFAULT_BILL_SCAN_SETTINGS);
  const [saved, setSaved] = useState<BillScanSettings>(DEFAULT_BILL_SCAN_SETTINGS);
  const [showKey, setShowKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // "Other" shows the free-text model field; a saved model outside the list opens with it.
  const [otherModel, setOtherModel] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const testRun = useRef(0);
  const navigation = useNavigation();
  const [leaveAction, setLeaveAction] = useState<Parameters<typeof navigation.dispatch>[0] | null>(null);

  useEffect(() => {
    void loadBillScanSettings().then((value) => { setSettings(value); setSaved(value); setOtherModel(!isKnownGeminiModel(value.geminiModel)); }).catch(() => setError('Could not load the bill scan settings.')).finally(() => setLoading(false));
  }, []);

  const change = (next: Partial<BillScanSettings>) => {
    setSettings((current) => ({ ...current, ...next }));
    setNotice(''); setError('');
    if ('geminiApiKey' in next || 'geminiModel' in next) { testRun.current += 1; setTesting(false); setTestResult(null); }
  };
  const changed = settings.onDevice !== saved.onDevice || settings.geminiApiKey !== saved.geminiApiKey || settings.geminiModel !== saved.geminiModel;
  // Leave only after the guard has turned off: dispatching while it is on would be caught again.
  const [confirmedLeave, setConfirmedLeave] = useState<Parameters<typeof navigation.dispatch>[0] | null>(null);
  useEffect(() => { if (confirmedLeave) navigation.dispatch(confirmedLeave); }, [confirmedLeave, navigation]);
  usePreventRemove(changed && !saving && !confirmedLeave, ({ data }) => setLeaveAction(data.action));

  const testKey = async () => {
    const run = ++testRun.current;
    setTesting(true); setTestResult(null);
    try {
      await testGeminiKey(settings);
      if (run === testRun.current) setTestResult({ ok: true, message: `The key works with ${settings.geminiModel.trim() || DEFAULT_GEMINI_MODEL}.` });
    } catch (cause) {
      if (run === testRun.current) setTestResult({ ok: false, message: cause instanceof Error ? cause.message : 'Could not test the key.' });
    } finally {
      if (run === testRun.current) setTesting(false);
    }
  };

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
          <View accessibilityRole="radiogroup" accessibilityLabelledBy="gemini-model-label" style={styles.chips}>
            {GEMINI_MODEL_CHOICES.map((model) => {
              const selected = !otherModel && settings.geminiModel.trim() === model;
              return <Pressable key={model} accessibilityRole="radio" accessibilityState={{ selected, checked: selected, disabled: loading || saving }} disabled={loading || saving} onPress={() => { setOtherModel(false); change({ geminiModel: model }); }} style={[styles.chip, selected && styles.chipSelected]}>
                <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{model}{model === DEFAULT_GEMINI_MODEL ? ' (default)' : ''}</Text>
              </Pressable>;
            })}
            <Pressable accessibilityRole="radio" accessibilityState={{ selected: otherModel, checked: otherModel, disabled: loading || saving }} disabled={loading || saving} onPress={() => setOtherModel(true)} style={[styles.chip, otherModel && styles.chipSelected]}>
              <Text style={[styles.chipText, otherModel && styles.chipTextSelected]}>Other…</Text>
            </Pressable>
          </View>
          {otherModel ? <TextInput
            accessibilityLabel="Other Gemini model name"
            value={settings.geminiModel}
            onChangeText={(geminiModel) => change({ geminiModel })}
            placeholder={DEFAULT_GEMINI_MODEL}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!loading && !saving}
            style={styles.input}
          /> : null}
          <Text style={styles.meta}>Default: {DEFAULT_GEMINI_MODEL}. {otherModel ? ' Type the exact model name from Google AI Studio, then use Test key.' : ''}</Text>
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: loading || saving || testing || !settings.geminiApiKey.trim(), busy: testing }} disabled={loading || saving || testing || !settings.geminiApiKey.trim()} onPress={() => void testKey()} style={[styles.test, (loading || saving || testing || !settings.geminiApiKey.trim()) && styles.disabled]}>
            <Text style={styles.green}>{testing ? 'Testing…' : 'Test key'}</Text>
          </Pressable>
          {testResult ? <Text accessibilityRole="alert" style={testResult.ok ? styles.notice : styles.testError}>{testResult.message}</Text> : null}
        </View>

        <Text style={styles.meta}>With Gemini’s free tier, Google may use what you send to improve its products, so avoid bills with customers’ personal details.</Text>
        <FormError message={error} />
        {notice ? <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text> : null}
        <ActionButton title={saving ? 'Saving…' : 'Save'} onPress={() => void save()} disabled={loading || saving || !changed} />
      </ScrollView>
      <ConfirmationDialog
        visible={!!leaveAction}
        title="Leave without saving?"
        message="Your changes to the bill scan settings have not been saved."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onCancel={() => setLeaveAction(null)}
        onConfirm={() => {
          if (!leaveAction) return;
          const action = leaveAction;
          setLeaveAction(null);
          setConfirmedLeave(action);
        }}
      />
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
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#D5DAD7', backgroundColor: '#F8FAF9' },
  chipSelected: { backgroundColor: '#E7F2ED', borderColor: '#176B50' },
  chipText: { color: '#43554B', fontSize: 13, fontWeight: '600' },
  chipTextSelected: { color: '#176B50', fontWeight: '800' },
  test: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: '#CFDFD5', marginTop: 4 },
  disabled: { opacity: 0.5 },
  testError: { color: '#A74737', fontSize: 14, fontWeight: '600' },
  notice: { color: '#176B50', fontSize: 14, fontWeight: '600' },
});
