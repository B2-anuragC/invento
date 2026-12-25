import { isDeviceOnly } from '@/services/runtime-mode';
import { useEffect, useSyncExternalStore } from 'react';
import { AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { useRouter } from 'expo-router';
import { appSession } from '@/services/api';
import { getSyncStatus, lastDownloadedAt, setOfflineConnectivity, subscribeSyncStatus, syncOffline, type SyncStatus } from '@/services/offline-catalog';
import { syncDue } from '@/services/sync-schedule';

// When this app last started a scheduled sync. Saved changes wait for it (or for Sync now).
let lastAttempt = 0;
/** How often the app checks whether the 30-minute sync is due. */
const DUE_CHECK_MS = 60 * 1000;

export function syncLabel(status: SyncStatus): string {
  if (status.syncing) return 'Syncing…';
  if (status.online) return 'Saved on device';
  if (status.offlineReason === 'server') return 'Server unreachable';
  if (status.offlineReason === 'network') return 'No internet';
  return 'Offline';
}

export function OfflineSyncStatus() {
  const status = useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getSyncStatus);
  const router = useRouter();
  useEffect(() => {
    if (Platform.OS === 'web') return;
    // The session is checked on each run, not once here, so signing in after starting as a guest still syncs.
    // The server is called only when SYNC_INTERVAL_MS has passed since the last sync,
    // counted from the download time saved on the phone, so reopening the app does not sync early.
    let checking = false;
    const runIfDue = async () => {
      const session = appSession.current;
      if (checking || AppState.currentState !== 'active' || !session?.businessId || isDeviceOnly(session)) return;
      checking = true;
      try {
        if (!syncDue({ lastSync: await lastDownloadedAt(session), lastAttempt })) return;
        lastAttempt = Date.now();
        void syncOffline(session);
      } finally { checking = false; }
    };
    // The network state only updates the label; getting the internet back does not sync.
    const unsubscribe = NetInfo.addEventListener((network) => {
      setOfflineConnectivity(network.isConnected !== false && network.isInternetReachable !== false);
    });
    const foreground = AppState.addEventListener('change', (state) => { if (state === 'active') void runIfDue(); });
    void runIfDue();
    const timer = setInterval(() => { void runIfDue(); }, DUE_CHECK_MS);
    return () => { unsubscribe(); foreground.remove(); clearInterval(timer); };
  }, []);
  // Routine background refreshes must not insert a banner and move every screen down.
  if (isDeviceOnly(appSession.current) || Platform.OS === 'web' || !appSession.current?.businessId || (status.online && !status.pending && !status.message)) return null;
  return <View style={styles.banner}><Pressable accessibilityRole="button" onPress={() => router.push('/settings/sync')} style={styles.button}><Text style={styles.text}>{syncLabel(status)}{status.pending ? ` · ${status.pending} pending` : ''}{status.conflicts ? ` · ${status.conflicts} need attention` : ''} · View sync</Text></Pressable></View>;
}
const styles = StyleSheet.create({ banner: { backgroundColor: '#FFF3DB' }, button: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 16 }, text: { color: '#6E4D16', fontSize: 12, fontWeight: '600' } });
