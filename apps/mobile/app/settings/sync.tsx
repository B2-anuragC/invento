import { actionLabel } from '@/services/offline-actions';
import { isDeviceOnly } from '@/services/runtime-mode';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AppScreen, ConfirmationDialog } from '@/components/invento-ui';
import { ScreenHeading } from '@/components/screen-heading';
import { appSession, getApiServerUrl } from '@/services/api';
import { getSyncStatus, prepareOfflineTransactionReview, applyOfflineTransactionReview, offlineCommands, retryOfflineConflict, subscribeSyncStatus, syncOffline, previewOfflineDiscard, discardOfflineCommand, keepOfflineChange } from '@/services/offline-catalog';
import type { OfflineCommand } from '@/services/offline-model';
import { formatDateTime } from '@/services/format';
export default function SyncScreen() {
  const router = useRouter();
  const status = useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getSyncStatus);
  const [commands, setCommands] = useState<OfflineCommand[]>([]);
  const [error, setError] = useState('');
  const [review, setReview] = useState<{ operationId: string; data: Awaited<ReturnType<typeof prepareOfflineTransactionReview>> } | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [discard, setDiscard] = useState<{ operationId: string; count: number } | null>(null);
  const [discardBusy, setDiscardBusy] = useState(false);
  const failed = (fallback: string) => (reason: unknown) => setError(reason instanceof Error ? reason.message : fallback);
  const askDiscard = (operationId: string) => { if (!appSession.current) return; setError(''); void previewOfflineDiscard(appSession.current, operationId).then((removed) => setDiscard({ operationId, count: removed.length })).catch(failed('Could not check this change.')); };
  const keepChange = (operationId: string) => { if (!appSession.current) return; setError(''); void keepOfflineChange(appSession.current, operationId).catch(failed('Could not keep this change.')); };
  useEffect(() => {
    let active = true;
    if (appSession.current) void offlineCommands(appSession.current).then((records) => { if (active) setCommands(records); }).catch((reason) => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [status]);
  return <AppScreen><ScrollView contentContainerStyle={styles.content}>
    <ScreenHeading title={isDeviceOnly(appSession.current) ? 'Device storage' : 'Sync status'} subtitle={isDeviceOnly(appSession.current) ? 'Records kept on this device' : 'Changes waiting to upload from this device'} />
    <Text selectable style={styles.meta}>{isDeviceOnly(appSession.current) ? appSession.current?.mode === 'guest' ? "Guest mode · All shop data stays on this phone until you create an account or sign in." : "Local-only mode · All business data stays on this device. No server connection is used." : `API server: ${getApiServerUrl()}`}</Text>
    <Text>{isDeviceOnly(appSession.current) ? 'Local storage ready' : status.online ? 'API available' : status.offlineReason === 'server' ? 'Server unreachable' : status.offlineReason === 'network' ? 'No internet' : 'Working offline'} · {status.pending} pending changes</Text>
    <Text style={styles.meta}>{isDeviceOnly(appSession.current) ? 'Changes stay in this app’s private device storage. Nothing is uploaded.' : status.message || 'Catalog, contacts, opening stock, sales and purchases save on this device and upload automatically.'}</Text>
    <Text style={styles.meta}>Last downloaded: {status.lastSync ? formatDateTime(status.lastSync) : 'Not downloaded yet'}</Text>
    <Pressable accessibilityRole="button" disabled={status.syncing} onPress={() => { if (appSession.current) void syncOffline(appSession.current, true); }} style={styles.primary}><Text style={{ color: '#FFFFFF' }}>{status.syncing ? 'Working…' : isDeviceOnly(appSession.current) ? 'Refresh local records' : 'Sync now'}</Text></Pressable>
    {error ? <Text accessibilityRole="alert">{error}</Text> : null}
    {commands.map((command) => <View key={command.operationId} style={styles.card}>
      <Text style={styles.name}>{command.planned ? actionLabel(command.planned) : `${String('name' in command.localRecord ? command.localRecord.name : command.entity === 'sale' ? 'Sale bill' : command.entity === 'purchase' ? 'Purchase bill' : 'Opening stock')} · ${command.action}`}</Text>
      <Text style={styles.meta}>{command.entity} · {command.state === 'conflict' ? 'Needs attention' : 'Waiting to synchronize'}</Text>
      {command.entity === 'sale' || command.entity === 'purchase' ? <Pressable accessibilityRole="button" onPress={() => router.push(command.entity === 'sale' ? `/sale/${command.entityId}` : `/purchase/${command.entityId}`)} style={styles.button}><Text>Review provisional bill →</Text></Pressable> : null}
      {command.error ? <Text style={styles.meta}>Last attempt: {command.error}</Text> : null}
      {command.state === 'conflict' && (command.entity === 'sale' || command.entity === 'purchase') ? <Pressable accessibilityRole="button" disabled={reviewBusy} onPress={() => { if (!appSession.current) return; setReviewBusy(true); setError(''); void prepareOfflineTransactionReview(appSession.current, command.operationId).then((data) => setReview({ operationId: command.operationId, data })).catch((reason) => setError(reason instanceof Error ? reason.message : 'Could not review bill.')).finally(() => setReviewBusy(false)); }} style={styles.button}><Text>{reviewBusy ? 'Checking item settings…' : 'Recalculate with current item settings →'}</Text></Pressable> : null}
      {command.state === 'conflict' ? <><Text style={styles.meta}>Your local change is retained. Review the error and the bill or catalog record. Retry keeps the original request and will not overwrite another device’s change.</Text><Pressable accessibilityRole="button" onPress={() => { if (appSession.current) void retryOfflineConflict(appSession.current, command.operationId); }} style={styles.button}><Text>Retry unchanged request</Text></Pressable>{command.action === 'update' && (command.entity === 'products' || command.entity === 'customers' || command.entity === 'suppliers') ? <Pressable accessibilityRole="button" accessibilityHint="Replaces the other device's change to this record with yours" onPress={() => keepChange(command.operationId)} style={styles.button}><Text>Keep my change →</Text></Pressable> : null}<Pressable accessibilityRole="button" accessibilityHint="Removes this change from the phone so the rest can sync" onPress={() => askDiscard(command.operationId)} style={styles.button}><Text style={{ color: '#B3261E' }}>Discard this change</Text></Pressable></> : null}
    </View>)}
    {!commands.length ? <Text style={styles.meta}>No pending changes or transactions.</Text> : null}
  </ScrollView><ConfirmationDialog danger visible={!!discard} title="Discard this change?" message={discard ? `The server refused this change. Discarding removes it from this phone${discard.count > 1 ? `, together with ${discard.count - 1} later change${discard.count > 2 ? 's' : ''} that depend on it` : ''}. The phone will then show the server's version. This cannot be undone.` : ''} confirmLabel={discardBusy ? 'Discarding…' : 'Discard'} cancelLabel="Keep it" onCancel={() => { if (!discardBusy) setDiscard(null); }} onConfirm={() => { if (!discard || !appSession.current || discardBusy) return; setDiscardBusy(true); void discardOfflineCommand(appSession.current, discard.operationId).catch(failed('Could not discard this change.')).finally(() => { setDiscardBusy(false); setDiscard(null); }); }} /><ConfirmationDialog visible={!!review} title="Review recalculated bill" message={review ? `Original total: ₹${review.data.originalTotal}
Updated total: ₹${review.data.record.total}
Payment recorded: ₹${review.data.record.amountPaid ?? 0}
Quantities are unchanged. Current GST and selling-option settings will be used. Approve this bill to retry synchronization.` : ''} confirmLabel={reviewBusy ? 'Updating…' : 'Approve and retry'} cancelLabel="Cancel" onCancel={() => { if (!reviewBusy) setReview(null); }} onConfirm={() => { if (!review || !appSession.current || reviewBusy) return; setReviewBusy(true); void applyOfflineTransactionReview(appSession.current, review.operationId, review.data.token).then(() => setReview(null)).catch((reason) => { setReview(null); setError(reason instanceof Error ? reason.message : 'Could not update bill.'); }).finally(() => setReviewBusy(false)); }} /></AppScreen>;
}
const styles = StyleSheet.create({ content: { padding: 20, gap: 16 }, title: { fontSize: 24, fontWeight: '800', color: '#24332A' }, meta: { color: '#69766E', fontSize: 13, lineHeight: 20 }, button: { minHeight: 44, justifyContent: 'center' }, primary: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', backgroundColor: '#176B50', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10, alignItems: 'center' }, card: { backgroundColor: '#FFFFFF', borderRadius: 14, padding: 16, gap: 8 }, name: { fontWeight: '700', color: '#24332A' } });
