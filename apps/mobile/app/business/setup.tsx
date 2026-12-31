import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { canCreateShop, newShopId, SHOP_NAME_MAX } from '@invento/shared';

import { appSession, createBusiness, fetchBusinesses, logoutSession, persistSession, type AppSession, type BusinessMembership } from '@/services/api';

// Kept outside the component: the session is app-wide state, not render state.
function setCurrentSession(session: AppSession | null) {
  appSession.current = session;
}

export default function BusinessSetupScreen() {
  const router = useRouter();
  const [businesses, setBusinesses] = useState<BusinessMembership[]>([]);
  const [name, setName] = useState('');
  // Made on the first try and kept for retries, so a lost answer cannot make a second shop.
  const shopId = useRef('');
  const [loading, setLoading] = useState(true);
  const [businessesLoadFailed, setBusinessesLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);

  const clearErrorOnEdit = () => {
    if (error) setError('');
  };

  useEffect(() => {
    let active = true;
    const session = appSession.current;
    if (!session) {
      router.replace('/auth/login');
      return () => { active = false; };
    }

    fetchBusinesses(session)
      .then(async (result) => {
        if (!active) return;
        setBusinesses(result);
        setBusinessesLoadFailed(false);
        const selected = result.find((membership) => membership.business.id === session.businessId)
          ?? (result.length === 1 ? result[0] : null);
        if (selected) {
          const updatedSession = {
            ...session,
            businessId: selected.business.id,
            businessName: selected.business.name,
          };
          await persistSession(updatedSession);
          if (!active) return;
          setCurrentSession(updatedSession);
          router.replace('/(tabs)');
        } else setLoading(false);
      })
      .catch((loadError: unknown) => {
        if (active) {
          setBusinessesLoadFailed(true);
          setLoading(false);
          setError(loadError instanceof Error ? loadError.message : 'Could not open your shop.');
        }
      });

    return () => { active = false; };
  }, [router, loadAttempt]);

  const retryLoad = () => {
    setError('');
    setBusinessesLoadFailed(false);
    setLoading(true);
    setLoadAttempt((attempt) => attempt + 1);
  };

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    const session = appSession.current;
    if (session) {
      try {
        await logoutSession(session);
      } catch {
        setCurrentSession(null);
      }
    }
    router.replace('/auth/login');
  };

  const chooseBusiness = async (businessId: string, businessName?: string) => {
    const session = appSession.current;
    if (!session) {
      router.replace('/auth/login');
      return;
    }
    const selectedBusinessName = businessName ?? businesses.find(
      (membership) => membership.business.id === businessId,
    )?.business.name;
    const selected = {
      ...session,
      businessId,
      ...(selectedBusinessName ? { businessName: selectedBusinessName } : {}),
    };
    setCurrentSession(selected);
    try {
      await persistSession(selected);
      router.replace('/(tabs)');
    } catch (saveError) {
      setCurrentSession(session);
      setError(saveError instanceof Error ? saveError.message : 'Could not open the shop.');
    }
  };

  const handleCreate = async () => {
    const session = appSession.current;
    const cleanName = name.trim();
    if (!session || !canCreateShop(cleanName) || saving) return;

    setSaving(true);
    setError('');
    try {
      shopId.current ||= newShopId(cleanName);
      const business = await createBusiness(session, { name: cleanName, slug: shopId.current });
      await chooseBusiness(business.id, business.name);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Could not create your shop.');
    } finally {
      setSaving(false);
    }
  };

  const canCreate = canCreateShop(name);
  const guest = appSession.current?.mode === 'guest';

  // An account normally has one shop, which opens by itself: show nothing to choose while it loads.
  if (loading) {
    return (
      <SafeAreaView edges={['bottom']} style={[styles.safeArea, styles.opening]}>
        <ActivityIndicator size="large" color="#176B50" />
        <Text style={styles.openingText}>Opening your shop…</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['bottom']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Text style={styles.brand}>Invento</Text>
        <Text style={styles.title}>{businessesLoadFailed ? 'Could not open your shop' : businesses.length ? 'Choose your shop' : 'Set up your shop'}</Text>
        <Text style={styles.subtitle}>{guest ? 'Guest mode · your shop is saved only on this phone. You can create an account later and move it online.' : businesses.length ? 'This account has more than one shop. Choose the one to open.' : businessesLoadFailed ? 'Check your connection and try again.' : 'Enter your shop name to start.'}</Text>

        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {businessesLoadFailed ? <View style={styles.recovery}>
          <Pressable accessibilityRole="button" onPress={retryLoad} disabled={signingOut} style={styles.createButton}>
            <Text style={styles.createButtonText}>Try again</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => void signOut()} disabled={signingOut} style={styles.linkButton}>
            <Text style={styles.linkText}>{signingOut ? 'Signing out…' : guest ? 'Leave guest mode' : 'Sign out'}</Text>
          </Pressable>
        </View> : null}

        {businesses.map((membership) => (
          <Pressable
            key={membership.business.id}
            onPress={() => void chooseBusiness(membership.business.id, membership.business.name)}
            style={styles.businessRow}>
            <View style={styles.businessIcon}><Text style={styles.businessInitial}>{membership.business.name.slice(0, 1).toUpperCase()}</Text></View>
            <View style={styles.businessText}>
              <Text style={styles.businessName}>{membership.business.name}</Text>
            </View>
            <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.chevron}>›</Text>
          </Pressable>
        ))}

        {!businessesLoadFailed && !businesses.length ? <View style={styles.createSection}>
          <Text style={styles.label}>Shop name</Text>
          <TextInput accessibilityLabel="Shop name"
            value={name}
            onChangeText={(value) => {
              setName(value);
              clearErrorOnEdit();
            }}
            onSubmitEditing={() => void handleCreate()}
            placeholder="e.g. Shree Aluminium & Hardware"
            placeholderTextColor="#9CA3AF"
            style={styles.input}
            maxLength={SHOP_NAME_MAX}
          />
          <Pressable
            accessibilityRole="button"
            disabled={saving || !canCreate}
            onPress={() => void handleCreate()}
            style={[styles.createButton, (saving || !canCreate) && styles.disabled]}>
            <Text style={styles.createButtonText}>{saving ? 'Starting…' : 'Start'}</Text>
          </Pressable>
        </View> : null}

        {!businessesLoadFailed && !guest ? (
          <Pressable accessibilityRole="button" onPress={() => router.push('/business/restore')} style={styles.businessRow}>
            <View style={styles.businessText}>
              <Text style={styles.businessName}>Restore from a backup</Text>
              <Text style={styles.businessMeta}>Bring back a shop from its backup file (.zip)</Text>
            </View>
            <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.chevron}>›</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F5F5F5' },
  content: { flexGrow: 1, padding: 24,
    width: '100%', maxWidth: 480, alignSelf: 'center', paddingBottom: 36 },
  brand: { color: '#176B50', fontSize: 13, fontWeight: '800', textTransform: 'uppercase' },
  title: { marginTop: 12, color: '#24332A', fontSize: 30, fontWeight: '800' },
  subtitle: { marginTop: 8, marginBottom: 24, color: '#737B77', fontSize: 14, lineHeight: 20 },
  error: { color: '#A74737', backgroundColor: '#FBECEA', borderRadius: 10, padding: 12, marginBottom: 16, fontSize: 13 },
  opening: { alignItems: 'center', justifyContent: 'center', gap: 14 },
  openingText: { color: '#737B77', fontSize: 14 },
  businessRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E2E2', borderRadius: 14, padding: 13, marginBottom: 9 },
  businessIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#E7F2ED', alignItems: 'center', justifyContent: 'center' },
  businessInitial: { color: '#176B50', fontSize: 16, fontWeight: '800' },
  businessText: { flex: 1, minWidth: 0, marginLeft: 12 },
  businessName: { color: '#24332A', fontSize: 14, fontWeight: '700' },
  businessMeta: { marginTop: 4, color: '#737B77', fontSize: 11 },
  chevron: { color: '#737B77', fontSize: 24, paddingHorizontal: 6 },
  createSection: { marginBottom: 16, padding: 18, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E2E2', borderRadius: 16 },
  label: { color: '#43554B', fontSize: 12, fontWeight: '700', marginBottom: 7 },
  input: { backgroundColor: '#F9FAFB', borderWidth: 1, borderColor: '#E2E2E2', borderRadius: 12, paddingHorizontal: 13, paddingVertical: 12, marginBottom: 15, color: '#24332A', fontSize: 14 },
  createButton: { minHeight: 50, alignItems: 'center', justifyContent: 'center', backgroundColor: '#176B50', borderRadius: 12, marginTop: 4 },
  createButtonText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  disabled: { backgroundColor: '#9CA3AF' },
  recovery: { marginBottom: 20 },
  linkButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  linkText: { color: '#176B50', fontSize: 14, fontWeight: '700' },
});
