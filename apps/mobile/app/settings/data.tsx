import { useState } from 'react';
import { usePathname, useRouter } from 'expo-router';
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { backupSummary, canCreateShop, SHOP_ID_MAX, SHOP_NAME_MAX, shopIdFrom, type BackupPreview } from '@invento/shared';

import { ActionButton, AppScreen, ConfirmationDialog } from '@/components/invento-ui';
import { ScreenHeading } from '@/components/screen-heading';
import { appSession, GUEST_BACKUP_MESSAGE } from '@/services/api';
import { formatDateTime } from '@/services/format';
import { shopIdHint } from '@/services/shop-id-hint';
import { usePermissions } from '@/services/permissions';
import { isDeviceOnly } from '@/services/runtime-mode';
import { downloadShopBackup, fileSize, pickBackupFile, restoreAsNewShop, restoreIntoCurrentShop, shareShopBackup, uploadShopBackup, type BackupFile } from '@/services/shop-backup';

/**
 * Backup & restore: download the whole shop as one .zip (records, images and
 * history) to keep or move, and restore one as a new shop. Owners only. Served
 * as /business/restore from shop setup too, where it only restores as a new
 * shop (that path needs no shop permission: there may be no shop yet).
 */
export default function BackupScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const { access } = usePermissions();
  const session = appSession.current;
  const newOnly = pathname === '/business/restore' || !session?.businessId;
  const isOwner = !newOnly && access?.role === 'OWNER';

  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<BackupFile | null>(null);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [confirmInto, setConfirmInto] = useState(false);
  const [done, setDone] = useState('');

  const fail = (reason: unknown) => setError(reason instanceof Error ? reason.message : 'Something went wrong. Try again.');
  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    setError('');
    setDone('');
    try {
      await work();
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy('');
    }
  };

  if (!session) return null;
  if (isDeviceOnly(session) || Platform.OS === 'web') {
    return (
      <AppScreen>
        <ScrollView contentContainerStyle={styles.content}>
          <ScreenHeading title="Backup & restore" subtitle="A copy of your whole shop in one file" />
          <Text style={styles.meta}>{Platform.OS === 'web' ? 'Use the Invento web portal (Backup & restore tab of your shop) to download or restore a backup in a browser.' : GUEST_BACKUP_MESSAGE}</Text>
          {isDeviceOnly(session) && session.mode === 'guest' ? <ActionButton title="Create an account" onPress={() => router.push('/guest/account')} /> : null}
        </ScrollView>
      </AppScreen>
    );
  }

  const download = () =>
    run('Preparing the backup…', async () => {
      const file = await downloadShopBackup(session);
      setSaved(file);
      await shareShopBackup(file).catch(fail);
    });

  const choose = () =>
    run('Uploading and checking the backup…', async () => {
      setPreview(null);
      const file = await pickBackupFile();
      if (!file) return;
      const checked = await uploadShopBackup(session, file);
      setPreview(checked);
      setName(checked.shop.name);
      setSlug(checked.shop.slug);
    });

  const restoreNew = () =>
    run('Restoring… this can take a few minutes for a large shop.', async () => {
      if (!preview) return;
      await restoreAsNewShop(session, preview.importId, name, shopIdFrom(slug));
      router.replace('/(tabs)');
    });

  const restoreInto = () =>
    run('Restoring into this shop…', async () => {
      if (!preview) return;
      setConfirmInto(false);
      await restoreIntoCurrentShop(session, preview.importId);
      setDone(`Restored ${preview.shop.name} into this shop.`);
      setPreview(null);
    });

  return (
    <AppScreen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <ScreenHeading title="Backup & restore" subtitle="A copy of your whole shop in one file" />

        {isOwner ? (
          <View style={styles.card}>
            <Text style={styles.title}>Download full backup</Text>
            <Text style={styles.meta}>
              One .zip file with everything in {session.businessName ?? 'this shop'}: products and their images, stock and its history, sales, purchases, returns, payments, customers, suppliers, shop settings, bill-scan names and the activity log.
            </Text>
            <Text style={styles.meta}>Save it to Files or Google Drive, or send it to yourself. It holds every price and contact, so keep it private.</Text>
            <ActionButton title={busy.startsWith('Preparing') ? 'Preparing…' : 'Download and share'} disabled={!!busy} onPress={() => void download()} />
            {saved ? (
              <>
                <Text style={styles.meta}>Last backup: {saved.name} · {fileSize(saved.size)}</Text>
                <ActionButton title="Share again" variant="secondary" disabled={!!busy} onPress={() => void shareShopBackup(saved).catch(fail)} />
              </>
            ) : null}
          </View>
        ) : !newOnly ? (
          <Text style={styles.meta}>Only the shop owner can download a full backup of this shop.</Text>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.title}>Restore from a backup</Text>
          <Text style={styles.meta}>Choose a backup .zip made by Invento. It becomes a new shop that you own, with every product, image, bill and payment exactly as it was. Records are added as yours; team members are not part of a backup.</Text>
          <ActionButton title={busy.startsWith('Uploading') ? 'Checking…' : preview ? 'Choose another file' : 'Choose backup file'} variant={preview ? 'secondary' : 'primary'} disabled={!!busy} onPress={() => void choose()} />
          {preview ? (
            <View style={styles.preview}>
              <Text style={styles.title}>{preview.shop.name}</Text>
              <Text style={styles.meta}>Backup made {formatDateTime(preview.exportedAt)}</Text>
              <View style={styles.counts}>
                {backupSummary(preview.counts).map((item) => (
                  <View key={item.label} style={styles.count}>
                    <Text style={styles.countValue}>{item.count.toLocaleString('en-IN')}</Text>
                    <Text style={styles.meta}>{item.label}</Text>
                  </View>
                ))}
              </View>
              {preview.warnings.map((warning) => (
                <Text key={warning} style={styles.warning}>{warning}</Text>
              ))}
              <Text style={styles.label}>New shop name</Text>
              <TextInput accessibilityLabel="New shop name" value={name} maxLength={SHOP_NAME_MAX} onChangeText={setName} style={styles.input} />
              <Text style={styles.label}>Unique shop ID</Text>
              <TextInput accessibilityLabel="Unique shop ID" value={slug} maxLength={SHOP_ID_MAX} autoCapitalize="none" autoCorrect={false} onChangeText={setSlug} style={styles.input} />
              {shopIdHint(name, shopIdFrom(slug)) ? <Text style={styles.error}>{shopIdHint(name, shopIdFrom(slug))}</Text> : null}
              <Text style={styles.meta}>If this shop already exists on the server, choose another ID, e.g. {shopIdFrom(`${preview.shop.slug}-copy`)}.</Text>
              <ActionButton title="Restore as a new shop" disabled={!!busy || !canCreateShop({ name, shopId: shopIdFrom(slug) })} onPress={() => void restoreNew()} />
              {isOwner ? <ActionButton title="Restore into this shop instead" variant="secondary" disabled={!!busy} onPress={() => setConfirmInto(true)} /> : null}
            </View>
          ) : null}
        </View>

        {busy ? <Text accessibilityRole="text" style={styles.meta}>{busy}</Text> : null}
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {done ? <Text accessibilityRole="text" style={styles.success}>{done}</Text> : null}
      </ScrollView>
      <ConfirmationDialog
        visible={confirmInto}
        title="Restore into this shop?"
        message={`${session.businessName ?? 'This shop'} must still be empty: no products, customers, suppliers or bills of its own. If it has any, nothing is changed.`}
        confirmLabel="Restore"
        cancelLabel="Cancel"
        onCancel={() => setConfirmInto(false)}
        onConfirm={() => void restoreInto()}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 16 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, padding: 16, gap: 10 },
  title: { fontSize: 16, fontWeight: '700', color: '#24332A' },
  meta: { color: '#69766E', fontSize: 13, lineHeight: 20 },
  preview: { borderTopWidth: 1, borderTopColor: '#E3E8E4', paddingTop: 12, gap: 8 },
  counts: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  count: { minWidth: '28%' },
  countValue: { fontSize: 18, fontWeight: '700', color: '#24332A' },
  warning: { color: '#8A5A00', backgroundColor: '#FFF6E0', borderRadius: 8, padding: 8, fontSize: 13 },
  label: { fontSize: 13, fontWeight: '600', color: '#24332A', marginTop: 4 },
  input: { borderWidth: 1, borderColor: '#D5DDD8', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: '#24332A', backgroundColor: '#FFFFFF' },
  error: { color: '#B3261E' },
  success: { color: '#176B50', fontWeight: '600' },
});
