import type { TextInputInstance } from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ActionButton } from '@/components/invento-ui';
import { signInError } from '@/services/auth-validation';
import { appSession, fetchBusinesses, loginWithEmail, persistSession, loadSession, hasOfflineBusiness, startGuestSession, type AppSession } from '@/services/api';
import { LOCAL_ONLY } from '@/services/runtime-mode';

// Guest shops are kept in the phone app's own database; web keeps sign-in only.
const guestAvailable = Platform.OS !== 'web' && !LOCAL_ONLY;

export default function LoginScreen() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [error, setError] = useState('');
  const passwordRef = useRef<TextInputInstance>(null);
  // On web this screen is mounted beneath deep links as the stack's initial route.
  // It must not navigate away from them, so it only routes once it is shown.
  const isFocused = useIsFocused();

  useEffect(() => {
    if (!isFocused) return;
    let active = true;
    const restore = async () => {
      const session = await loadSession();
      if (!session) {
        if (active) setCheckingSession(false);
        return;
      }

      try {
        if (await hasOfflineBusiness(session)) {
          if (!active) return;
          // The scheduled sync (every 30 minutes) takes it from here.
          router.replace('/(tabs)');
          return;
        }
        const memberships = await fetchBusinesses(session);
        if (!active) return;
        const selected = memberships.find((membership) => membership.business.id === session.businessId);
        if (selected) {
          const restored = { ...(appSession.current ?? session), businessName: selected.business.name };
          appSession.current = restored;
          await persistSession(restored);
          router.replace('/(tabs)');
        } else {
          router.replace('/business/setup');
        }
      } catch (restoreError) {
        if (active) {
          setError(restoreError instanceof Error ? restoreError.message : 'Could not restore your session.');
          setCheckingSession(false);
        }
      }
    };

    void restore();
    return () => { active = false; };
  }, [router, isFocused]);

  const handleSignIn = async () => {
    if (loading) return;
    const missing = signInError({ email, password });
    if (missing) {
      setError(missing);
      return;
    }
    try {
      setLoading(true);
      setError('');
      const response = await loginWithEmail(email, password);
      const session: AppSession = { ...response, businessId: '' };
      appSession.current = session;
      await persistSession(session);
      router.replace('/business/setup');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to sign in right now.');
    } finally {
      setLoading(false);
    }
  };

  const handleGuest = async () => {
    if (loading) return;
    try {
      setLoading(true);
      setError('');
      await startGuestSession();
      router.replace('/business/setup');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not open guest mode on this phone.');
    } finally {
      setLoading(false);
    }
  };

  if (checkingSession) {
    return (
      <SafeAreaView edges={['bottom']} style={[styles.safeArea, styles.loading]}>
        <ActivityIndicator size="large" color="#176B50" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['bottom']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <View style={styles.hero}>
          <Text style={styles.badge}>Invento</Text>
          <Text style={styles.title}>Your shop.
Your day, simplified.</Text>
          <Text style={styles.subtitle}>
            Stock, sales and purchases — together in one simple workspace.
          </Text>
        </View>

        <View style={styles.card}>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Text style={styles.label}>Email address</Text>
          <TextInput accessibilityLabel="Email address"
            value={email}
            onChangeText={setEmail}
            style={styles.input}
            placeholder="name@business.com"
            placeholderTextColor="#9CA3AF"
            autoCapitalize="none" keyboardType="email-address" autoComplete="email" textContentType="emailAddress"
            returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordRef.current?.focus()}
          />

          <Text style={styles.label}>Password</Text>
          <TextInput accessibilityLabel="Password"
            value={password}
            onChangeText={setPassword}
            style={styles.input}
            placeholder="Enter your password"
            placeholderTextColor="#9CA3AF"
            secureTextEntry
            ref={passwordRef}
            autoComplete="current-password" textContentType="password"
            returnKeyType="go" onSubmitEditing={handleSignIn}
          />

          <Text accessibilityRole="link" style={styles.forgot} onPress={() => router.push({ pathname: '/auth/reset-password', params: email.trim() ? { email: email.trim() } : {} })}>
            Forgot password?
          </Text>

          <ActionButton fullWidth title={loading ? 'Signing in...' : 'Sign in'} onPress={handleSignIn} disabled={loading} />

          <View style={styles.secondaryRow}>
            <ActionButton title="Create account" variant="secondary" onPress={() => router.push('/auth/register')} />
          </View>
        </View>

        {guestAvailable ? <View style={styles.guest}>
          <ActionButton fullWidth title="Continue as guest" variant="secondary" onPress={() => void handleGuest()} disabled={loading} />
          <Text style={styles.guestNote}>No account needed. Your shop is saved only on this phone; create an account later to move it online.</Text>
        </View> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F5F5F5',
  },
  loading: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 24,
    width: '100%', maxWidth: 480, alignSelf: 'center',
  },
  hero: {
    marginBottom: 24,
  },
  badge: {
    alignSelf: 'flex-start',
    backgroundColor: '#E7F2ED',
    color: '#176B50',
    borderRadius: 999,
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 10,
    paddingVertical: 6,
    overflow: 'hidden',
  },
  title: {
    marginTop: 16,
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '800',
    color: '#24332A',
  },
  subtitle: {
    marginTop: 12,
    fontSize: 15,
    lineHeight: 22,
    color: '#737B77',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E2E2E2',
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    color: '#43554B',
    marginBottom: 8,
  },
  error: {
    backgroundColor: '#FBECEA',
    borderRadius: 10,
    padding: 12,
    color: '#A74737',
    fontSize: 13,
    marginBottom: 16,
  },
  input: {
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#E2E2E2',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 18,
    color: '#24332A',
    fontSize: 15,
  },
  secondaryRow: {
    marginTop: 12,
  },
  forgot: {
    alignSelf: 'flex-end',
    marginTop: -8,
    marginBottom: 16,
    paddingVertical: 4,
    color: '#176B50',
    fontSize: 13,
    fontWeight: '700',
  },
  guest: {
    marginTop: 20,
    gap: 8,
  },
  guestNote: {
    fontSize: 13,
    lineHeight: 19,
    color: '#737B77',
    textAlign: 'center',
  },
});
