// The slide-up panel for one API key in Profile → Bill scan: add or change the
// key, its name and model, test it, switch it on or off, and see what it has
// been used for on this phone.
import { useRef, useState } from 'react';
import { Ionicons } from '@/components/ui/icon';
import { KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { ActionButton } from '@/components/invento-ui';
import { FormError } from '@/components/form-error';
import { formatDateTime } from '@/services/format';
import { testScanKey } from '@/services/scan-runner';
import { defaultModel, isKnownModel, modelChoices, PROVIDERS, providerLabel, scanKeyError, statusText, tidyKey, usageLine, usageTotals, type KeyBlock, type KeyStatus, type KeyUsage, type ScanKey, type ScanProvider } from '@/services/scan-keys-core';

const KEY_PAGE: Record<ScanProvider, { url: string; label: string }> = {
  gemini: { url: 'https://aistudio.google.com/apikey', label: 'Get a free key in Google AI Studio' },
  claude: { url: 'https://platform.claude.com/settings/keys', label: 'Get a key in the Claude Console' },
};

export function ScanKeySheet({ initial, isNew, others, usage, status, block, now, onSave, onDelete, onRetry, onClose }: {
  initial: ScanKey; isNew: boolean; others: readonly ScanKey[];
  usage: KeyUsage | undefined; status: KeyStatus; block: KeyBlock | undefined; now: number;
  onSave: (key: ScanKey) => Promise<void>; onDelete: () => void; onRetry: () => void; onClose: () => void;
}) {
  const [key, setKey] = useState(initial);
  const [showKey, setShowKey] = useState(isNew);
  const [otherModel, setOtherModel] = useState(!isKnownModel(initial.provider, initial.model));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const testRun = useRef(0);

  const change = (next: Partial<ScanKey>) => {
    setKey((current) => ({ ...current, ...next }));
    setError('');
    if ('apiKey' in next || 'model' in next || 'provider' in next) { testRun.current += 1; setTesting(false); setTestResult(null); }
  };
  const chooseProvider = (provider: ScanProvider) => { setOtherModel(false); change({ provider, model: defaultModel(provider) }); };

  const test = async () => {
    const run = ++testRun.current;
    const tidy = tidyKey(key);
    setTesting(true); setTestResult(null);
    try {
      await testScanKey(tidy);
      if (run === testRun.current) setTestResult({ ok: true, message: `The key works with ${tidy.model}.` });
    } catch (cause) {
      if (run === testRun.current) setTestResult({ ok: false, message: cause instanceof Error ? cause.message : 'Could not test the key.' });
    } finally {
      if (run === testRun.current) setTesting(false);
    }
  };

  const save = async () => {
    const problem = scanKeyError(key, others);
    if (problem) { setError(problem); return; }
    setSaving(true);
    try { await onSave(tidyKey(key)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the key.'); setSaving(false); }
  };

  const totals = usageTotals(usage, now);
  const name = providerLabel(key.provider);
  const busy = saving;
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>{isNew ? 'Add API key' : `${name} · ${initial.name}`}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.close}><Ionicons name="close" size={22} color="#243B31" /></Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
            {isNew ? (
              <View accessibilityRole="radiogroup" accessibilityLabel="Provider" style={styles.chips}>
                {PROVIDERS.map((provider) => {
                  const selected = key.provider === provider;
                  return <Pressable key={provider} accessibilityRole="radio" accessibilityState={{ selected, checked: selected }} onPress={() => chooseProvider(provider)} style={[styles.chip, selected && styles.chipSelected]}><Text style={[styles.chipText, selected && styles.chipTextSelected]}>{providerLabel(provider)}</Text></Pressable>;
                })}
              </View>
            ) : null}

            <Text nativeID="scan-key-name" style={styles.label}>Name</Text>
            <TextInput accessibilityLabelledBy="scan-key-name" accessibilityLabel="Key name" value={key.name} onChangeText={(value) => change({ name: value })} placeholder={`${name} key`} maxLength={30} editable={!busy} style={styles.input} />

            <Text nativeID="scan-key-secret" style={styles.label}>{name} API key</Text>
            <View style={styles.row}>
              <TextInput accessibilityLabelledBy="scan-key-secret" accessibilityLabel={`${name} API key`} value={key.apiKey} onChangeText={(value) => change({ apiKey: value })} placeholder="Paste the key" secureTextEntry={!showKey} autoCapitalize="none" autoCorrect={false} editable={!busy} style={[styles.input, styles.fill]} />
              <Pressable accessibilityRole="button" accessibilityLabel={showKey ? 'Hide API key' : 'Show API key'} onPress={() => setShowKey((value) => !value)} style={styles.show}><Text style={styles.green}>{showKey ? 'Hide' : 'Show'}</Text></Pressable>
            </View>
            <Text style={styles.meta}>Kept in this phone’s secure storage and never sent to Invento.</Text>
            {isNew ? <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(KEY_PAGE[key.provider].url)}><Text style={styles.green}>{KEY_PAGE[key.provider].label}</Text></Pressable> : null}

            <Text nativeID="scan-key-model" style={styles.label}>Model</Text>
            <View accessibilityRole="radiogroup" accessibilityLabelledBy="scan-key-model" style={styles.chips}>
              {modelChoices(key.provider).map((model) => {
                const selected = !otherModel && key.model.trim() === model;
                return <Pressable key={model} accessibilityRole="radio" accessibilityState={{ selected, checked: selected, disabled: busy }} disabled={busy} onPress={() => { setOtherModel(false); change({ model }); }} style={[styles.chip, selected && styles.chipSelected]}><Text style={[styles.chipText, selected && styles.chipTextSelected]}>{model}{model === defaultModel(key.provider) ? ' (default)' : ''}</Text></Pressable>;
              })}
              <Pressable accessibilityRole="radio" accessibilityState={{ selected: otherModel, checked: otherModel, disabled: busy }} disabled={busy} onPress={() => setOtherModel(true)} style={[styles.chip, otherModel && styles.chipSelected]}><Text style={[styles.chipText, otherModel && styles.chipTextSelected]}>Other…</Text></Pressable>
            </View>
            {otherModel ? <TextInput accessibilityLabel={`Other ${name} model name`} value={key.model} onChangeText={(value) => change({ model: value })} placeholder={defaultModel(key.provider)} autoCapitalize="none" autoCorrect={false} editable={!busy} style={styles.input} /> : null}

            <View style={styles.row}>
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy || testing || !key.apiKey.trim(), busy: testing }} disabled={busy || testing || !key.apiKey.trim()} onPress={() => void test()} style={[styles.outline, (busy || testing || !key.apiKey.trim()) && styles.disabled]}><Text style={styles.green}>{testing ? 'Testing…' : 'Test key'}</Text></Pressable>
              {testResult ? <Text accessibilityRole="alert" style={[styles.fill, testResult.ok ? styles.good : styles.bad]}>{testResult.message}</Text> : null}
            </View>

            {isNew ? null : (
              <View style={styles.panel}>
                <Text style={styles.label}>Usage on this phone</Text>
                <View style={styles.figure}><Text style={styles.meta}>Today</Text><Text style={styles.value}>{usageLine(totals.today)}</Text></View>
                <View style={styles.figure}><Text style={styles.meta}>This month</Text><Text style={styles.value}>{usageLine(totals.month)}</Text></View>
                <Text style={styles.meta}>{usage?.lastUsed ? `Last used ${formatDateTime(new Date(usage.lastUsed))}` : 'Not used yet'}</Text>
                <View style={styles.figure}>
                  <Text style={[styles.value, (status === 'limit' || status === 'rejected') && styles.bad]}>{statusText(status, block, (time) => formatDateTime(new Date(time)))}</Text>
                  {status === 'limit' || status === 'rejected' ? <Pressable accessibilityRole="button" onPress={onRetry} style={styles.outline}><Text style={styles.green}>Try it again</Text></Pressable> : null}
                </View>
                {block && (status === 'limit' || status === 'rejected') ? <Text style={styles.meta}>{block.message}</Text> : null}
              </View>
            )}

            <View style={styles.switchRow}>
              <View style={styles.fill}>
                <Text style={styles.label}>Active</Text>
                <Text style={styles.meta}>{key.enabled ? 'Scans may use this key.' : 'Kept with its usage, but not used for scans.'}</Text>
              </View>
              <Switch accessibilityLabel="Active" value={key.enabled} onValueChange={(enabled) => change({ enabled })} disabled={busy} />
            </View>
            <FormError message={error} />
          </ScrollView>
          <View style={styles.actions}>
            {isNew ? null : <View style={styles.small}><ActionButton fullWidth variant="secondary" title="Delete" onPress={onDelete} disabled={busy} /></View>}
            <View style={styles.large}><ActionButton fullWidth title={saving ? 'Saving…' : 'Save'} onPress={() => void save()} disabled={busy} /></View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { maxHeight: '92%', backgroundColor: '#FFFFFF', borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 16, paddingBottom: 28, gap: 10 },
  header: { flexDirection: 'row', alignItems: 'center' },
  title: { flex: 1, fontSize: 18, fontWeight: '800', color: '#24332A' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  body: { gap: 8, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 4 },
  fill: { flex: 1 },
  label: { fontSize: 14, fontWeight: '700', color: '#24332A', marginTop: 4 },
  meta: { fontSize: 13, color: '#5F6763', lineHeight: 19 },
  value: { fontSize: 14, fontWeight: '700', color: '#24332A' },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#D5DAD7', borderRadius: 10, paddingHorizontal: 12, fontSize: 15, color: '#111827', backgroundColor: '#F8FAF9' },
  show: { minHeight: 44, paddingHorizontal: 10, justifyContent: 'center' },
  green: { color: '#176B50', fontWeight: '700', fontSize: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#D5DAD7', backgroundColor: '#F8FAF9' },
  chipSelected: { backgroundColor: '#E7F2ED', borderColor: '#176B50' },
  chipText: { color: '#43554B', fontSize: 13, fontWeight: '600' },
  chipTextSelected: { color: '#176B50', fontWeight: '800' },
  outline: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: '#CFDFD5' },
  disabled: { opacity: 0.5 },
  good: { color: '#176B50', fontSize: 14, fontWeight: '600' },
  bad: { color: '#A74737', fontSize: 14, fontWeight: '600' },
  panel: { backgroundColor: '#F4F7F5', borderRadius: 12, padding: 12, gap: 6, marginTop: 4 },
  figure: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  actions: { flexDirection: 'row', gap: 10 },
  small: { flex: 1 },
  large: { flex: 2 },
});
