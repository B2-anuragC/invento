import type { TextInputInstance } from 'react-native';
import { useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ActionButton } from '@/components/invento-ui';
import { cleanEmailCode, forgotPasswordError, NO_ACCOUNT_FOR_EMAIL_MESSAGE, PASSWORD_RULE_HINT, resetCodeSentNotice, resetPasswordError } from '@invento/shared';

import { requestPasswordReset, resetPasswordAndSignIn } from '@/services/account-email';

/** Forgotten password: email → code from the email + new password → signed in. */
export default function ResetPasswordScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string }>();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const passwordRef = useRef<TextInputInstance>(null);
  const repeatRef = useRef<TextInputInstance>(null);

  const edited = () => { if (error) setError(''); };

  const sendCode = async () => {
    if (loading) return;
    const missing = forgotPasswordError({ email });
    if (missing) { setError(missing); return; }
    setLoading(true);
    setError('');
    try {
      await requestPasswordReset(email);
      setStep('code');
      setNotice(resetCodeSentNotice(email));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not send the code. Try again.');
    } finally {
      setLoading(false);
    }
  };

  const reset = async () => {
    if (loading) return;
    const missing = resetPasswordError({ code, password, repeat });
    if (missing) { setError(missing); return; }
    setLoading(true);
    setError('');
    try {
      await resetPasswordAndSignIn(email, code, password);
      router.replace('/business/setup');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not reset your password. Try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView edges={['bottom']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Text style={styles.brand}>Invento</Text>
        <Text style={styles.title}>Reset your password</Text>
        <Text style={styles.subtitle}>
          {step === 'email'
            ? 'Enter the email address of your account. We will email you a code.'
            : 'Enter the code from the email and choose a new password. Other phones and browsers will be signed out.'}
        </Text>

        <View style={styles.form}>
          {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text> : null}
          {step === 'email' ? (
            <>
              <Text style={styles.label}>Email address</Text>
              <TextInput accessibilityLabel="Email address"
                value={email}
                onChangeText={(value) => { setEmail(value); edited(); }}
                placeholder="name@business.com"
                placeholderTextColor="#9CA3AF"
                autoCapitalize="none" keyboardType="email-address" autoComplete="email" textContentType="emailAddress"
                returnKeyType="send" onSubmitEditing={() => void sendCode()}
                style={styles.input}
                maxLength={254}
                autoFocus
              />
              <ActionButton fullWidth title={loading ? 'Sending…' : 'Send code'} onPress={() => void sendCode()} disabled={loading} />
              {error === NO_ACCOUNT_FOR_EMAIL_MESSAGE ? <ActionButton fullWidth variant="secondary" title="Create an account" onPress={() => router.replace('/auth/register')} disabled={loading} /> : null}
            </>
          ) : (
            <>
              {notice ? <Text style={styles.notice}>{notice}</Text> : null}
              <Text style={styles.label}>Code from the email</Text>
              <TextInput accessibilityLabel="Code from the email"
                value={code}
                onChangeText={(value) => { setCode(cleanEmailCode(value)); edited(); }}
                placeholder="6-digit code"
                placeholderTextColor="#9CA3AF"
                keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode"
                returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordRef.current?.focus()}
                style={[styles.input, styles.code]}
                maxLength={6}
                autoFocus
              />
              <Text style={styles.label}>New password</Text>
              <TextInput accessibilityLabel="New password"
                value={password}
                onChangeText={(value) => { setPassword(value); edited(); }}
                placeholder="Create a strong password"
                placeholderTextColor="#9CA3AF"
                secureTextEntry
                ref={passwordRef}
                autoComplete="new-password" textContentType="newPassword"
                returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => repeatRef.current?.focus()}
                style={styles.input}
                maxLength={200}
              />
              <Text style={styles.passwordHint}>{PASSWORD_RULE_HINT}</Text>
              <Text style={styles.label}>Repeat new password</Text>
              <TextInput accessibilityLabel="Repeat new password"
                value={repeat}
                onChangeText={(value) => { setRepeat(value); edited(); }}
                placeholder="Type it again"
                placeholderTextColor="#9CA3AF"
                secureTextEntry
                ref={repeatRef}
                autoComplete="new-password" textContentType="newPassword"
                returnKeyType="go" onSubmitEditing={() => void reset()}
                style={styles.input}
                maxLength={200}
              />
              <ActionButton fullWidth title={loading ? 'Saving…' : 'Save password and sign in'} onPress={() => void reset()} disabled={loading} />
              <View style={styles.secondaryRow}>
                <ActionButton fullWidth variant="secondary" title="Send a new code" onPress={() => void sendCode()} disabled={loading} />
              </View>
              <Text style={styles.footer} onPress={() => { setStep('email'); setCode(''); setError(''); setNotice(''); }}>
                Wrong email? <Text style={styles.footerAction}>Change it</Text>
              </Text>
            </>
          )}
        </View>

        <Text style={styles.footer} onPress={() => router.replace('/auth/login')}>
          Remembered it? <Text style={styles.footerAction}>Sign in</Text>
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F5F5F5' },
  content: { flexGrow: 1, justifyContent: 'center', padding: 24, width: '100%', maxWidth: 480, alignSelf: 'center' },
  brand: { color: '#176B50', fontSize: 13, fontWeight: '800', textTransform: 'uppercase' },
  title: { marginTop: 12, color: '#24332A', fontSize: 30, fontWeight: '800' },
  subtitle: { marginTop: 8, marginBottom: 22, color: '#737B77', fontSize: 14, lineHeight: 20 },
  form: { padding: 20, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E2E2', borderRadius: 18 },
  error: { color: '#A74737', backgroundColor: '#FBECEA', borderRadius: 10, padding: 12, marginBottom: 16, fontSize: 13 },
  notice: { color: '#176B50', backgroundColor: '#E7F2ED', borderRadius: 10, padding: 12, marginBottom: 16, fontSize: 13, lineHeight: 19 },
  label: { color: '#43554B', fontSize: 12, fontWeight: '700', marginBottom: 7 },
  input: { backgroundColor: '#F9FAFB', borderWidth: 1, borderColor: '#E2E2E2', borderRadius: 12, paddingHorizontal: 13, paddingVertical: 12, marginBottom: 16, color: '#24332A', fontSize: 15 },
  code: { fontSize: 22, letterSpacing: 6, fontWeight: '700' },
  passwordHint: { marginTop: -8, marginBottom: 16, color: '#737B77', fontSize: 12, lineHeight: 18 },
  secondaryRow: { marginTop: 12 },
  footer: { marginTop: 20, textAlign: 'center', color: '#737B77', fontSize: 13 },
  footerAction: { color: '#176B50', fontWeight: '700' },
});
