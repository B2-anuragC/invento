import { usePermissions, clientRoutePermissions } from '@/services/permissions';
import { ScreenHeading, screenStyles } from '@/components/screen-heading';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { hasTeam, type MembershipRecord } from '@invento/shared';
import { useFocusEffect, useRouter } from 'expo-router';
import { Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { ActionButton, AppScreen, ConfirmationDialog, ListCard } from '@/components/invento-ui';
import { GuestStrip } from '@/components/guest-strip';
import { VerifyEmailCard } from '@/components/verify-email-card';
import { accessRequest, appSession, deleteGuestShop, grantedAccess, logoutSession, persistSession, updateProfile } from '@/services/api';
import { setCostsShownOnDevice, useCostsShownOnDevice } from '@/services/cost-visibility';
import { COST_PERMISSION } from '@/services/cost-visibility-core';
import { confirmWithDeviceLock } from '@/services/device-unlock';
import { phoneError as validatePhone } from '@/services/contact-validation';
import { getSyncStatus, subscribeSyncStatus } from '@/services/offline-catalog';
import { logoutDialog } from '@/services/unsaved-changes';

export default function ProfileScreen() {
  const router = useRouter();
  const { can, access, refresh } = usePermissions();
  // Purchase prices are off on every phone until switched on here, which asks for the phone's lock.
  const costsShown = useCostsShownOnDevice();
  const [mayShowCosts, setMayShowCosts] = useState(false);
  const [costBusy, setCostBusy] = useState(false);
  const [costError, setCostError] = useState('');
  useFocusEffect(useCallback(() => {
    let active = true;
    const session = appSession.current;
    if (session?.businessId) grantedAccess(session).then((granted) => { if (active) setMayShowCosts(granted.permissions.includes(COST_PERMISSION)); }).catch(() => undefined);
    return () => { active = false; };
  }, []));
  const changeCostsShown = async (next: boolean) => {
    if (costBusy) return;
    setCostBusy(true);
    setCostError('');
    try {
      if (next) {
        const unlocked = await confirmWithDeviceLock('Show purchase prices on this phone');
        if (!unlocked.ok) { if (unlocked.message) setCostError(unlocked.message); return; }
      }
      await setCostsShownOnDevice(next);
      refresh();
    } catch {
      setCostError('Could not change this setting. Try again.');
    } finally {
      setCostBusy(false);
    }
  };
  const [loggingOut, setLoggingOut] = useState(false);
  const [profile, setProfile] = useState(() => appSession.current?.user ?? null);
  const [name, setName] = useState(() => appSession.current?.user.name ?? '');
  const [phone, setPhone] = useState(() => appSession.current?.user.phone ?? '');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState('');
  const [phoneError, setPhoneError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const guest = appSession.current?.mode === 'guest';
  const [confirming, setConfirming] = useState<'logout' | 'delete' | null>(null);
  // Pricing access matters only when someone besides the owner uses the shop. "Team and
  // roles" always shows to whoever may add people, or the first person could never be added.
  const [members, setMembers] = useState<MembershipRecord[]>([]);
  const canSeeMembers = !guest && can('members.view');
  useFocusEffect(useCallback(() => {
    if (!canSeeMembers) return;
    let active = true;
    accessRequest<MembershipRecord[]>('members')
      .then((result) => { if (active) setMembers(result); })
      // Offline: both screens need the server anyway.
      .catch(() => undefined);
    return () => { active = false; };
  }, [canSeeMembers]));
  const team = !guest && hasTeam(access, members);
  const canAddPeople = !guest && can('members.invite');

  const beginEditing = () => {
    setName(profile?.name ?? '');
    setPhone(profile?.phone ?? '');
    setNameError('');
    setPhoneError('');
    setSubmitError('');
    setEditing(true);
  };

  const cancelEditing = () => {
    setName(profile?.name ?? '');
    setPhone(profile?.phone ?? '');
    setNameError('');
    setPhoneError('');
    setSubmitError('');
    setEditing(false);
  };

  const clearFieldErrorsOnEdit = (field: 'name' | 'phone' | 'submit') => {
    if (field === 'name') setNameError('');
    if (field === 'phone') setPhoneError('');
    if (field === 'submit') setSubmitError('');
  };

  const handleSaveProfile = async () => {
    if (saving) return;
    const session = appSession.current;
    const cleanName = name.trim();
    if (!session) {
      setSubmitError('Sign in again to edit your profile.');
      return;
    }
    if (cleanName.length < 2) {
      setNameError('Name must contain at least 2 characters.');
      setSubmitError('');
      return;
    }
    const invalidPhone = validatePhone(phone);
    if (invalidPhone) {
      setPhoneError(invalidPhone);
      setSubmitError('');
      return;
    }

    setSaving(true);
    setNameError('');
    setPhoneError('');
    setSubmitError('');
    try {
      const updatedUser = await updateProfile(session, { name: cleanName, phone: phone.trim() });
      const updatedSession = { ...session, user: updatedUser };
      appSession.current = updatedSession;
      setProfile(updatedUser);
      setName(updatedUser.name);
      setPhone(updatedUser.phone ?? '');
      setEditing(false);
      try {
        await persistSession(updatedSession);
      } catch {
        setSubmitError('Profile updated, but could not save the session on this device.');
      }
    } catch (saveError: unknown) {
      setSubmitError(saveError instanceof Error ? saveError.message : 'Could not update your profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteGuestShop = async () => {
    setConfirming(null);
    const session = appSession.current;
    if (!session || loggingOut) return;
    setLoggingOut(true);
    try {
      await deleteGuestShop(session);
      router.replace('/auth/login');
    } catch (failure) {
      setSubmitError(failure instanceof Error ? failure.message : 'Could not delete the guest shop.');
      setLoggingOut(false);
    }
  };

  // Unsent changes are named in the log-out confirmation, kept up to date while it is open.
  const unsyncedChanges = useSyncExternalStore(subscribeSyncStatus, () => getSyncStatus().pending, () => getSyncStatus().pending);
  const logoutWording = logoutDialog(unsyncedChanges);
  const handleLogout = async () => {
    setConfirming(null);
    if (loggingOut) return;
    setLoggingOut(true);
    const session = appSession.current;
    if (session) {
      try {
        await logoutSession(session);
      } catch {
        appSession.current = null;
      }
    }
    router.replace('/auth/login');
  };

  return (
    <AppScreen>
      <ScrollView contentContainerStyle={[styles.content, screenStyles.content]} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <ScreenHeading title="Your account" subtitle="Profile, shop and preferences" />
        <GuestStrip />
        {guest ? null : <VerifyEmailCard />}

        <View style={styles.card}>
          <Text style={styles.avatar}>{profile?.name?.slice(0, 1).toUpperCase() ?? 'I'}</Text>
          {editing ? (
            <View style={styles.editFields}>
              <Text style={styles.fieldLabel}>Name</Text>
              <TextInput accessibilityLabel="Name"
                value={name}
                onChangeText={(value) => {
                  setName(value);
                  clearFieldErrorsOnEdit('name');
                  clearFieldErrorsOnEdit('submit');
                }}
                style={styles.input}
                placeholder="Your name"
                placeholderTextColor="#9CA3AF"
                autoCapitalize="words"
                maxLength={100}
              />
              {nameError ? <Text style={styles.error}>{nameError}</Text> : null}
              <Text style={styles.fieldLabel}>Phone</Text>
              <TextInput accessibilityLabel="Phone"
                value={phone}
                onChangeText={(value) => {
                  setPhone(value);
                  clearFieldErrorsOnEdit('phone');
                  clearFieldErrorsOnEdit('submit');
                }}
                style={styles.input}
                placeholder="Add a phone number"
                placeholderTextColor="#9CA3AF"
                keyboardType="phone-pad"
                maxLength={30}
              />
              {phoneError ? <Text style={styles.error}>{phoneError}</Text> : null}
            </View>
          ) : (
            <>
              <Text style={styles.name}>{profile?.name ?? 'Account'}</Text>
              <Text style={styles.role}>{guest ? 'Guest · no account yet' : profile?.email ?? ''}</Text>
              <Text style={styles.role}>{profile?.phone || 'Phone not added'}</Text>
            </>
          )}
          {submitError ? <Text style={styles.error}>{submitError}</Text> : null}
        </View>

        <ListCard title="Your shop">
          <View style={styles.row}>
            <Text style={styles.label}>Shop</Text>
            <Text style={styles.value}>{appSession.current?.businessName ?? 'Selected shop'}</Text>
          </View>
        </ListCard>

        <View style={styles.actions}>
          <ListCard title="Your workspace">
            {[
              { title: 'Inventory', detail: 'Stock health and availability', route: '/(tabs)/inventory' },
              { title: 'Sales history', detail: 'Invoices and repeat sales', route: '/(tabs)/sales' },
              { title: 'Purchase history', detail: 'Supplier invoices and replenishment', route: '/(tabs)/purchases' },
              { title: 'People & contacts', detail: 'Customers and suppliers', route: '/people' },
              { title: 'Shop details', detail: 'Address, GSTIN and invoice prefixes', route: '/settings/shop' },
              ...(team || canAddPeople ? [{ title: 'Team and roles', detail: team ? 'Who can use this shop and what they can do' : 'Add staff and choose what they can see', route: '/settings/access' }] : []),
              ...(team ? [{ title: 'Pricing access', detail: 'Control price visibility', route: '/settings/pricing' }] : []),
              ...(Platform.OS === 'android' ? [{ title: 'Google Drive', detail: 'Where the Gallery saves photos and files', route: '/settings/google-drive' }] : []),
              ...(!guest && access?.role === 'OWNER' ? [{ title: 'Backup & restore', detail: 'Download the whole shop as one file, or restore one', route: '/settings/data' }] : []),
              ...(Platform.OS !== 'web' ? [{ title: 'Bill scan', detail: 'API keys and usage for reading bills on this phone', route: '/settings/bill-scan' }] : []),
            ].filter(item => { const required = clientRoutePermissions(item.route); return !required.length || required.some(can); }).map((item) => (
              <Pressable key={item.route} accessibilityRole="button" onPress={() => router.push(item.route as Parameters<typeof router.push>[0])} style={styles.row}>
                <View style={{ flex: 1 }}><Text style={styles.value}>{item.title}</Text><Text style={styles.role}>{item.detail}</Text></View>
                <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={{ color: '#737B77', fontSize: 24 }}>›</Text>
              </Pressable>
            ))}
          </ListCard>
          {mayShowCosts ? (
            <ListCard title="Purchase prices">
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.value}>Show purchase prices on this phone</Text>
                  <Text style={styles.role}>{costsShown ? 'Purchase prices, purchase bill amounts and stock value at cost are visible on this phone.' : 'Hidden: they show as -- on this phone. Switching on asks for the phone’s fingerprint, face or screen lock, if it has one.'}</Text>
                </View>
                <Switch accessibilityLabel="Show purchase prices on this phone" value={costsShown} disabled={costBusy} onValueChange={(next) => void changeCostsShown(next)} />
              </View>
              {costError ? <Text accessibilityRole="alert" style={styles.error}>{costError}</Text> : null}
            </ListCard>
          ) : null}
          {editing ? (
            <>
              <ActionButton title={saving ? 'Saving…' : 'Save changes'} onPress={() => void handleSaveProfile()} disabled={saving} />
              <ActionButton title="Cancel" variant="secondary" onPress={cancelEditing} disabled={saving} />
            </>
          ) : (
            <ActionButton title="Edit profile" variant="secondary" onPress={beginEditing} />
          )}
          {Platform.OS !== 'web' ? <ActionButton title="Sync status" variant="secondary" onPress={() => router.push('/settings/sync')} /> : null}
          <ActionButton title={loggingOut ? 'Signing out…' : guest ? 'Leave guest mode' : 'Log out'} onPress={() => setConfirming('logout')} disabled={loggingOut || saving} />
          {guest ? <ActionButton title="Create account and move this shop" onPress={() => router.push('/guest/account')} disabled={loggingOut || saving} /> : null}
          {guest ? <ActionButton title="Delete guest shop" variant="danger" onPress={() => setConfirming('delete')} disabled={loggingOut || saving} /> : null}
          {guest ? null : <ActionButton title="Change password" variant="secondary" onPress={() => router.push('/settings/password')} disabled={loggingOut || saving} />}
          {guest ? null : <ActionButton title="Delete account" variant="danger" onPress={() => router.push('/settings/delete-account')} disabled={loggingOut || saving} />}
        </View>
        {guest
          ? <ConfirmationDialog visible={confirming === 'logout'} title="Leave guest mode?" message="Your guest shop stays on this phone. Choose Continue as guest on the sign-in screen to open it again." confirmLabel="Leave guest mode" cancelLabel="Stay" onConfirm={() => void handleLogout()} onCancel={() => setConfirming(null)} />
          : <ConfirmationDialog visible={confirming === 'logout'} danger={logoutWording.danger} title={logoutWording.title} message={logoutWording.message} confirmLabel={logoutWording.confirmLabel} cancelLabel={logoutWording.cancelLabel} onConfirm={() => void handleLogout()} onCancel={() => setConfirming(null)} />}
        <ConfirmationDialog danger visible={confirming === 'delete'} title={`Delete ${appSession.current?.businessName ?? 'your guest shop'}?`} message="This deletes the shop from this phone with all its products, customers, suppliers, stock, bills and payments. It was never uploaded, so it cannot be brought back." confirmLabel="Delete shop" cancelLabel="Keep shop" onConfirm={() => void handleDeleteGuestShop()} onCancel={() => setConfirming(null)} />
      </ScrollView>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: 20,
    paddingBottom: 32,
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
  },
  title: {
    fontSize: 28,
    fontWeight: '800',
    color: '#24332A',
    marginBottom: 18,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E2E2',
    marginBottom: 18,
  },
  avatar: {
    width: 70,
    height: 70,
    lineHeight: 70,
    borderRadius: 35,
    backgroundColor: '#E7F2ED',
    color: '#176B50',
    fontSize: 22,
    fontWeight: '800',
    textAlign: 'center',
    textAlignVertical: 'center',
    marginBottom: 12,
  },
  name: {
    fontSize: 24,
    fontWeight: '800',
    color: '#24332A',
  },
  role: {
    marginTop: 6,
    color: '#737B77',
    fontSize: 13,
  },
  editFields: {
    width: '100%',
    marginTop: 8,
  },
  fieldLabel: {
    color: '#43554B',
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
    textAlign: 'left',
  },
  input: {
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#E2E2E2',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    marginBottom: 14,
    color: '#24332A',
    fontSize: 14,
    width: '100%',
  },
  error: {
    marginTop: 12,
    color: '#A74737',
    fontSize: 13,
    textAlign: 'center',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F5F5F5',
  },
  label: {
    color: '#737B77',
    fontSize: 13,
  },
  value: {
    color: '#24332A',
    fontSize: 13,
    fontWeight: '600',
  },
  actions: {
    marginTop: 18,
    gap: 12,
  },
});
