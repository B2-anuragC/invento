import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { ActionButton, ConfirmationDialog, appColors } from '@/components/invento-ui';
import { Ionicons } from '@/components/ui/icon';
import { connectDrive, currentDriveAccount, disconnectDrive, driveAvailable, onDriveAccountChange, type DriveAccount } from '@/services/google-drive';

/** The Google account connected for the Gallery on this phone, kept in step everywhere. */
export function useDriveAccount() {
  const [account, setAccount] = useState<DriveAccount | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    let active = true;
    const stop = onDriveAccountChange((next) => { if (active) setAccount(next); });
    void currentDriveAccount().then((next) => { if (active) setAccount(next); }).catch(() => undefined).finally(() => { if (active) setChecking(false); });
    return () => { active = false; stop(); };
  }, []);
  return { account, checking };
}

/** Connect / disconnect Google Drive. `compact` shows only the connected account row. */
export function DriveAccountCard({ account, checking, compact = false }: { account: DriveAccount | null; checking: boolean; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const connect = async () => {
    setBusy(true); setError('');
    try { await connectDrive(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not connect Google Drive.'); }
    finally { setBusy(false); }
  };
  const disconnect = async () => {
    setConfirmDisconnect(false); setBusy(true); setError('');
    try { await disconnectDrive(); }
    catch { setError('Could not disconnect Google Drive.'); }
    finally { setBusy(false); }
  };

  // No Connect button where it can never work (iPhone, web): say where it does.
  if (!driveAvailable) {
    return (
      <View style={styles.card}>
        <Text style={styles.body}>Google Drive is available in the Android app.</Text>
      </View>
    );
  }

  if (checking) return <View style={styles.card}><ActivityIndicator color={appColors.primary} /></View>;

  if (!account) {
    return (
      <View style={styles.card}>
        <View style={styles.iconCircle}><Ionicons name="cloud-upload-outline" size={28} color={appColors.primary} /></View>
        <Text accessibilityRole="header" style={styles.title}>Connect Google Drive</Text>
        <Text style={styles.body}>Photos, PDFs and spreadsheets you add here are saved in an “Invento” folder in your own Google Drive. Invento can only see the files it saves there.</Text>
        <ActionButton title={busy ? 'Connecting…' : 'Connect Google account'} onPress={() => void connect()} disabled={busy} fullWidth />
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      </View>
    );
  }

  return (
    <View style={[styles.card, compact && styles.compact]}>
      <View style={styles.accountRow}>
        {account.photo ? <Image source={{ uri: account.photo }} style={styles.avatar} accessibilityIgnoresInvertColors /> : <View style={[styles.avatar, styles.avatarEmpty]}><Ionicons name="person" size={18} color={appColors.primary} /></View>}
        <View style={styles.fill}>
          <Text style={styles.label} numberOfLines={1}>{account.name ?? 'Google Drive'}</Text>
          <Text style={styles.meta} numberOfLines={1}>{account.email} · Drive / Invento</Text>
        </View>
        <ActionButton title={busy ? '…' : 'Disconnect'} variant="secondary" onPress={() => setConfirmDisconnect(true)} disabled={busy} />
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <ConfirmationDialog
        visible={confirmDisconnect}
        title="Disconnect Google Drive?"
        message="The Gallery stops showing your Drive files on this phone. Files already saved stay in your Google Drive."
        confirmLabel="Disconnect"
        danger
        onConfirm={() => void disconnect()}
        onCancel={() => setConfirmDisconnect(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#FFFFFF', borderRadius: 12, borderWidth: 1, borderColor: appColors.border, padding: 16, gap: 12 },
  compact: { paddingVertical: 10 },
  iconCircle: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#EDF4F0', alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18, fontWeight: '700', color: appColors.text },
  body: { fontSize: 14, lineHeight: 20, color: appColors.muted },
  accountRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: { width: 36, height: 36, borderRadius: 18 },
  avatarEmpty: { backgroundColor: '#EDF4F0', alignItems: 'center', justifyContent: 'center' },
  fill: { flex: 1, minWidth: 0 },
  label: { fontSize: 15, fontWeight: '700', color: appColors.text },
  meta: { fontSize: 12, color: appColors.muted },
  error: { color: '#A74737', fontSize: 13 },
});
