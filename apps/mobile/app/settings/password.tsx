import { PASSWORD_RULE_HINT } from '@invento/shared';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { AppScreen, ActionButton, appColors } from '@/components/invento-ui';
import { ScreenHeading } from '@/components/screen-heading';
import { FormError } from '@/components/form-error';
import { appSession, changePassword } from '@/services/api';

/**
 * Changes the password with the current one. Other phones and the web panel
 * are signed out, so a password someone else learned stops working at once.
 */
export default function ChangePasswordScreen() {
  const router = useRouter();
  const session = appSession.current;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const save = async () => {
    if (!session || saving) return;
    if (!current) { setError('Enter your current password.'); return; }
    if (next.length < 8) { setError(PASSWORD_RULE_HINT); return; }
    if (next !== repeat) { setError('The new passwords do not match.'); return; }
    setSaving(true); setError('');
    try {
      await changePassword(session, current, next);
      setDone(true);
      setCurrent(''); setNext(''); setRepeat('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not change your password.');
    } finally { setSaving(false); }
  };
  const field = (label: string, id: string, value: string, set: (value: string) => void, autoComplete: 'current-password' | 'new-password') => (
    <View style={styles.field}>
      <Text nativeID={id} style={styles.label}>{label}</Text>
      <TextInput accessibilityLabelledBy={id} accessibilityLabel={label} value={value} onChangeText={(text) => { set(text); setError(''); setDone(false); }} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete={autoComplete} editable={!saving} style={styles.input} />
    </View>
  );

  return (
    <AppScreen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <ScreenHeading title="Change password" subtitle={session?.user.email ?? 'Your Invento account'} />
        <View style={styles.card}>
          {field('Current password', 'current-password-label', current, setCurrent, 'current-password')}
          {field('New password', 'new-password-label', next, setNext, 'new-password')}
          <Text style={styles.hint}>{PASSWORD_RULE_HINT}</Text>
          {field('Repeat new password', 'repeat-password-label', repeat, setRepeat, 'new-password')}
          <Text style={styles.hint}>Other phones and the web panel will be signed out. This phone stays signed in.</Text>
        </View>
        <FormError message={error} />
        {done ? <Text accessibilityRole="alert" style={styles.done}>Password changed. Other devices have been signed out.</Text> : null}
        <ActionButton title={saving ? 'Changing…' : 'Change password'} onPress={() => void save()} disabled={saving || !session} />
        <ActionButton title={done ? 'Done' : 'Cancel'} variant="secondary" onPress={() => router.back()} disabled={saving} />
      </ScrollView>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 14 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#E4E7E5', padding: 16, gap: 12 },
  field: { gap: 6 },
  label: { fontSize: 15, fontWeight: '700', color: appColors.text },
  hint: { fontSize: 13, color: '#69766E', lineHeight: 19 },
  done: { color: '#176B50', fontWeight: '700' },
  input: { borderWidth: 1, borderColor: '#D5DAD7', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: appColors.text, backgroundColor: '#F8FAF9' },
});
