import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { AppScreen, ActionButton, ConfirmationDialog, appColors } from '@/components/invento-ui';
import { ScreenHeading } from '@/components/screen-heading';
import { FormError } from '@/components/form-error';
import { appSession, deleteAccount } from '@/services/api';

/**
 * Deletes the signed-in account (Play requires apps with accounts to offer
 * this in the app). It says exactly what happens to the person's shops, asks
 * for the password and a final confirmation, then signs out.
 */
export default function DeleteAccountScreen() {
  const router = useRouter();
  const session = appSession.current;
  const [password, setPassword] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  const remove = async () => {
    setConfirming(false);
    if (!session) return;
    setDeleting(true); setError('');
    try {
      await deleteAccount(session, password);
      router.replace('/auth/login');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete your account.');
      setDeleting(false);
    }
  };

  return (
    <AppScreen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ScreenHeading title="Delete account" subtitle={session?.user.email ?? "Your Invento account"} />
        <View style={styles.card}>
          <Text style={styles.label}>What happens</Text>
          <Text style={styles.body}>• Your name, email, phone and password are erased, and you are signed out on every device.</Text>
          <Text style={styles.body}>• A shop where you are the only member is deleted with all its products, customers, suppliers, stock, bills and payments.</Text>
          <Text style={styles.body}>• In a shop shared with others, you leave the team; the shop and its bills stay with them. If you are its only owner, make someone else the owner first.</Text>
          <Text style={styles.body}>• Changes on this phone that have not synced yet are deleted too.</Text>
          <Text style={[styles.body, styles.warning]}>This cannot be undone.</Text>
        </View>
        <View style={styles.card}>
          <Text nativeID="delete-password-label" style={styles.label}>Enter your password to continue</Text>
          <TextInput
            accessibilityLabelledBy="delete-password-label"
            accessibilityLabel="Password"
            value={password}
            onChangeText={(value) => { setPassword(value); setError(''); }}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="current-password"
            editable={!deleting}
            style={styles.input}
          />
        </View>
        <FormError message={error} />
        <ActionButton title={deleting ? 'Deleting…' : 'Delete my account'} variant="danger" onPress={() => setConfirming(true)} disabled={deleting || !password || !session} />
        <ActionButton title="Keep my account" variant="secondary" onPress={() => router.back()} disabled={deleting} />
      </ScrollView>
      <ConfirmationDialog danger visible={confirming} title="Delete your account?" message="Your account and the shops only you belong to are deleted for good." confirmLabel="Delete account" cancelLabel="Keep account" onConfirm={() => void remove()} onCancel={() => setConfirming(false)} />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 14 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#E4E7E5', padding: 16, gap: 8 },
  label: { fontSize: 15, fontWeight: '700', color: appColors.text },
  body: { fontSize: 14, color: appColors.text, lineHeight: 21 },
  warning: { color: '#A74737', fontWeight: '700' },
  input: { borderWidth: 1, borderColor: '#D5DAD7', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: appColors.text, backgroundColor: '#F8FAF9' },
});
