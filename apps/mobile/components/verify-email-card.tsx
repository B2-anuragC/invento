import { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { cleanEmailCode, emailCodeError } from '@invento/shared';

import { ActionButton, appColors } from '@/components/invento-ui';
import { appSession } from '@/services/api';
import { confirmVerificationCode, fetchEmailVerified, sendVerificationCode } from '@/services/account-email';

/**
 * Asks a signed-in person to verify their email when they have not: a code is
 * emailed and typed here. Shop owners can only add staff whose email is
 * verified. Shows nothing for guests, verified accounts or when offline.
 */
export function VerifyEmailCard() {
  const [verified, setVerified] = useState<boolean | null>(null);
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchEmailVerified(appSession.current).then((value) => { if (active) setVerified(value); });
    return () => { active = false; };
  }, []);

  const session = appSession.current;
  if (done) {
    return (
      <View style={styles.card}>
        <Text style={styles.success} accessibilityRole="alert">Your email is verified.</Text>
      </View>
    );
  }
  if (verified !== false || !session) return null;

  const send = async () => {
    setBusy(true); setError('');
    try {
      const result = await sendVerificationCode(session);
      if (result.emailVerified) { setDone(true); return; }
      setSent(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not send the code. Try again.');
    } finally { setBusy(false); }
  };

  const confirm = async () => {
    const problem = emailCodeError(code);
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    try {
      await confirmVerificationCode(session, code);
      setDone(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not check the code. Try again.');
    } finally { setBusy(false); }
  };

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>Verify your email</Text>
      <Text style={styles.body}>
        {sent
          ? `We sent a 6-digit code to ${session.user.email}. It works for 15 minutes. Check your spam folder too.`
          : `Confirm that ${session.user.email} is yours. A shop owner can add you to their team only after this, and you can reset your password by email.`}
      </Text>
      {sent ? (
        <>
          <TextInput accessibilityLabel="Code from the email"
            value={code}
            onChangeText={(value) => { setCode(cleanEmailCode(value)); if (error) setError(''); }}
            placeholder="6-digit code"
            placeholderTextColor="#9CA3AF"
            keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode"
            returnKeyType="done" onSubmitEditing={() => void confirm()}
            maxLength={6}
            style={styles.input}
          />
          <ActionButton fullWidth title={busy ? 'Checking…' : 'Verify'} onPress={() => void confirm()} disabled={busy} />
          <ActionButton fullWidth variant="secondary" title="Send a new code" onPress={() => void send()} disabled={busy} />
        </>
      ) : (
        <ActionButton fullWidth title={busy ? 'Sending…' : 'Email me a code'} onPress={() => void send()} disabled={busy} />
      )}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10, padding: 16, borderRadius: 16, borderWidth: 1, borderColor: '#F3D9A4', backgroundColor: '#FFF8EA' },
  title: { color: '#24332A', fontSize: 16, fontWeight: '800' },
  body: { color: '#5B6560', fontSize: 13, lineHeight: 19 },
  input: { backgroundColor: appColors.white, borderWidth: 1, borderColor: appColors.border, borderRadius: 12, paddingHorizontal: 13, paddingVertical: 10, color: '#24332A', fontSize: 20, letterSpacing: 6, fontWeight: '700' },
  error: { color: '#A74737', fontSize: 13 },
  success: { color: appColors.primary, fontSize: 14, fontWeight: '700' },
});
