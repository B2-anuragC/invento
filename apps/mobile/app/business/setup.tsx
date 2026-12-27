import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { canCreateShop, SHOP_ID_MAX, SHOP_NAME_MAX, shopIdFrom } from '@invento/shared';

import { appSession, createBusiness, fetchBusinesses, logoutSession, persistSession, type AppSession, type BusinessMembership } from '@/services/api';
import { shopIdHint } from '@/services/shop-id-hint';

// Kept outside the component: the session is app-wide state, not render state.
function setCurrentSession(session: AppSession | null) {
  appSession.current = session;
}

export default function BusinessSetupScreen() {
  const router = useRouter();
  const [businesses, setBusinesses] = useState<BusinessMembership[]>([]);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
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
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setBusinessesLoadFailed(true);
          setError(loadError instanceof Error ? loadError.message : 'Could not load your businesses.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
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
      setError(saveError instanceof Error ? saveError.message : 'Could not save the selected business.');
    }
  };

  const handleCreate = async () => {
    const session = appSession.current;
    const cleanName = name.trim();
    const cleanSlug = shopIdFrom(slug);
    if (!session || !canCreateShop({ name: cleanName, shopId: cleanSlug }) || saving) return;

    setSaving(true);
    setError('');
    try {
      const business = await createBusiness(session, { name: cleanName, slug: cleanSlug });
      await chooseBusiness(business.id, business.name);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Could not create your business.');
    } finally {
      setSaving(false);
    }
  };

  const canCreate = canCreateShop({ name, shopId: slug });
  const slugHint = shopIdHint(name, slug);

  return (
    <SafeAreaView edges={['bottom']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Text style={styles.brand}>Invento</Text>
        <Text style={styles.title}>Choose your shop</Text>
        <Text style={styles.subtitle}>{appSession.current?.mode === 'guest' ? 'Guest mode · your shop is saved only on this phone. You can create an account later and move it online.' : 'Business data stays separate for each shop you belong to.'}</Text>

        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {!loading && businessesLoadFailed ? <View style={styles.recovery}>
          <Pressable accessibilityRole="button" onPress={retryLoad} disabled={signingOut} style={styles.createButton}>
            <Text style={styles.createButtonText}>Try again</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => void signOut()} disabled={signingOut} style={styles.linkButton}>
            <Text style={styles.linkText}>{signingOut ? 'Signing out…' : appSession.current?.mode === 'guest' ? 'Leave guest mode' : 'Sign out'}</Text>
          </Pressable>
        </View> : null}

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Your businesses</Text>
          {loading ? <ActivityIndicator size="small" color="#176B50" /> : null}
        </View>
        {businesses.map((membership) => (
          <Pressable
            key={membership.business.id}
            onPress={() => void chooseBusiness(membership.business.id, membership.business.name)}
            style={styles.businessRow}>
            <View style={styles.businessIcon}><Text style={styles.businessInitial}>{membership.business.name.slice(0, 1).toUpperCase()}</Text></View>
            <View style={styles.businessText}>
              <Text style={styles.businessName}>{membership.business.name}</Text>
              <Text style={styles.businessMeta}>{membership.role.toLowerCase()} · {membership.business.slug}</Text>
            </View>
            <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.chevron}>›</Text>
          </Pressable>
        ))}
        {!loading && !businessesLoadFailed && businesses.length === 0 ? <Text style={styles.empty}>{appSession.current?.mode === 'guest' ? 'No shop on this phone yet.' : 'No business is linked to this account yet.'}</Text> : null}

        {!loading && !businessesLoadFailed && appSession.current?.mode !== 'guest' ? (
          <Pressable accessibilityRole="button" onPress={() => router.push('/business/restore')} style={styles.businessRow}>
            <View style={styles.businessText}>
              <Text style={styles.businessName}>Restore from a backup</Text>
              <Text style={styles.businessMeta}>Open a full backup (.zip) as a new shop</Text>
            </View>
            <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.chevron}>›</Text>
          </Pressable>
        ) : null}

        {!loading && !businessesLoadFailed ? <View style={styles.createSection}>
          <Text style={styles.sectionTitle}>Create a business</Text>
          <Text style={styles.formHint}>Use your shop name. You can update the details later.</Text>
          <Text style={styles.label}>Business name</Text>
          <TextInput accessibilityLabel="Business name"
            value={name}
            onChangeText={(value) => {
              setName(value);
              clearErrorOnEdit();
              if (!slugEdited) setSlug(shopIdFrom(value));
            }}
            placeholder="e.g. Shree Aluminium & Hardware"
            placeholderTextColor="#9CA3AF"
            style={styles.input}
            maxLength={SHOP_NAME_MAX}
          />
          <Text style={styles.label}>Unique shop ID</Text>
          <TextInput accessibilityLabel="Unique shop ID"
            value={slug}
            onChangeText={(value) => {
              setSlugEdited(true);
              setSlug(shopIdFrom(value));
              clearErrorOnEdit();
            }}
            placeholder="shree-aluminium"
            placeholderTextColor="#9CA3AF"
            autoCapitalize="none"
            style={[styles.input, slugHint ? styles.inputWithHint : null]}
            maxLength={SHOP_ID_MAX}
          />
          {slugHint ? <Text style={styles.fieldHint}>{slugHint}</Text> : null}
          <Pressable
            accessibilityRole="button"
            disabled={saving || !canCreate}
            onPress={() => void handleCreate()}
            style={[styles.createButton, (saving || !canCreate) && styles.disabled]}>
            <Text style={styles.createButtonText}>{saving ? 'Creating…' : 'Create shop'}</Text>
          </Pressable>
        </View> : null}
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
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  sectionTitle: { color: '#24332A', fontSize: 17, fontWeight: '700' },
  businessRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E2E2', borderRadius: 14, padding: 13, marginBottom: 9 },
  businessIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#E7F2ED', alignItems: 'center', justifyContent: 'center' },
  businessInitial: { color: '#176B50', fontSize: 16, fontWeight: '800' },
  businessText: { flex: 1, minWidth: 0, marginLeft: 12 },
  businessName: { color: '#24332A', fontSize: 14, fontWeight: '700' },
  businessMeta: { marginTop: 4, color: '#737B77', fontSize: 11 },
  chevron: { color: '#737B77', fontSize: 24, paddingHorizontal: 6 },
  empty: { color: '#737B77', fontSize: 13, marginBottom: 12 },
  createSection: { marginTop: 24, padding: 18, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E2E2', borderRadius: 16 },
  formHint: { color: '#737B77', fontSize: 12, lineHeight: 18, marginTop: 6, marginBottom: 18 },
  label: { color: '#43554B', fontSize: 12, fontWeight: '700', marginBottom: 7 },
  input: { backgroundColor: '#F9FAFB', borderWidth: 1, borderColor: '#E2E2E2', borderRadius: 12, paddingHorizontal: 13, paddingVertical: 12, marginBottom: 15, color: '#24332A', fontSize: 14 },
  createButton: { minHeight: 50, alignItems: 'center', justifyContent: 'center', backgroundColor: '#176B50', borderRadius: 12, marginTop: 4 },
  createButtonText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  disabled: { backgroundColor: '#9CA3AF' },
  recovery: { marginBottom: 20 },
  linkButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  linkText: { color: '#176B50', fontSize: 14, fontWeight: '700' },
  inputWithHint: { marginBottom: 6 },
  fieldHint: { color: '#A74737', fontSize: 12, lineHeight: 17, marginBottom: 15 },
});
