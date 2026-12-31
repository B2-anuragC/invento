// Bill scan settings for this phone: read bills here with the person's own API
// keys (Gemini or Claude, several, in their order), or send them to the server
// as before. Kept in the phone's secure storage, never uploaded; phones only
// (web has no secure storage).
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { DEFAULT_GEMINI_MODEL } from '@invento/shared';
import { scanKeyError, tidyKey, usableKeys, type ScanKey, type ScanProvider } from './scan-keys-core';

export type BillScanSettings = {
  /** On: the phone sends the photo straight to the provider. Off: the server reads it. */
  onDevice: boolean;
  /** In the order they are tried. */
  keys: ScanKey[];
};

type StoredKey = Omit<ScanKey, 'apiKey'>;

// The list holds no secrets; each key's secret has its own entry, so no entry outgrows secure storage.
const KEYS = { onDevice: 'invento.billScan.onDevice', list: 'invento.billScan.keys', secret: (id: string) => `invento.billScan.key.${id}` } as const;
// Before several keys could be saved, there was one Gemini key.
const LEGACY = { apiKey: 'invento.billScan.geminiApiKey', model: 'invento.billScan.geminiModel' } as const;
const LEGACY_ID = 'gemini-first';

export const DEFAULT_BILL_SCAN_SETTINGS: BillScanSettings = { onDevice: false, keys: [] };

/** Scanning on the phone is offered on Android and iOS only. */
export const onDeviceScanAvailable = Platform.OS !== 'web';

let cached: BillScanSettings | null = null;

const get = (key: string) => SecureStore.getItemAsync(key).catch(() => null);

function storedList(text: string | null): StoredKey[] | null {
  if (text === null) return null;
  try {
    const list: unknown = JSON.parse(text);
    if (!Array.isArray(list)) return [];
    return list.filter((entry): entry is StoredKey => !!entry && typeof entry.id === 'string' && (entry.provider === 'gemini' || entry.provider === 'claude') && typeof entry.name === 'string' && typeof entry.model === 'string')
      .map((entry) => ({ id: entry.id, provider: entry.provider as ScanProvider, name: entry.name, model: entry.model, enabled: entry.enabled !== false }));
  } catch {
    return [];
  }
}

async function writeKeys(keys: readonly ScanKey[], removed: readonly string[]): Promise<void> {
  for (const key of keys) await SecureStore.setItemAsync(KEYS.secret(key.id), key.apiKey);
  await SecureStore.setItemAsync(KEYS.list, JSON.stringify(keys.map(({ id, provider, name, model, enabled }): StoredKey => ({ id, provider, name, model, enabled }))));
  for (const id of removed) await SecureStore.deleteItemAsync(KEYS.secret(id)).catch(() => undefined);
}

export async function loadBillScanSettings(): Promise<BillScanSettings> {
  if (!onDeviceScanAvailable) return DEFAULT_BILL_SCAN_SETTINGS;
  if (cached) return cached;
  const [onDevice, list] = await Promise.all([get(KEYS.onDevice), get(KEYS.list)]);
  let stored = storedList(list);
  let keys: ScanKey[];
  if (stored === null) {
    // First run after the update: the single Gemini key becomes key 1.
    const [apiKey, model] = await Promise.all([get(LEGACY.apiKey), get(LEGACY.model)]);
    keys = apiKey ? [{ id: LEGACY_ID, provider: 'gemini', name: 'Gemini key', apiKey, model: model?.trim() || DEFAULT_GEMINI_MODEL, enabled: true }] : [];
    try {
      await writeKeys(keys, []);
      await Promise.all([LEGACY.apiKey, LEGACY.model].map((key) => SecureStore.deleteItemAsync(key).catch(() => undefined)));
    } catch {
      // Moved again on the next start; the key still works from memory until then.
    }
  } else {
    const secrets = await Promise.all(stored.map((entry) => get(KEYS.secret(entry.id))));
    stored = stored.filter((_, index) => !!secrets[index]);
    const present = secrets.filter((secret): secret is string => !!secret);
    keys = stored.map((entry, index) => ({ ...entry, apiKey: present[index] }));
  }
  cached = { onDevice: onDevice === 'true', keys };
  return cached;
}

/** Why these settings can't be saved, or ''. */
export function billScanSettingsError(settings: BillScanSettings): string {
  for (const key of settings.keys) {
    const problem = scanKeyError(key, settings.keys);
    if (problem) return `${key.name || 'Key'}: ${problem}`;
  }
  return '';
}

export async function saveBillScanSettings(settings: BillScanSettings): Promise<BillScanSettings> {
  if (!onDeviceScanAvailable) throw new Error('Scanning on the phone is available in the Android and iOS apps.');
  const next: BillScanSettings = { onDevice: settings.onDevice, keys: settings.keys.map(tidyKey) };
  const problem = billScanSettingsError(next);
  if (problem) throw new Error(problem);
  const before = (cached ?? await loadBillScanSettings()).keys;
  const kept = new Set(next.keys.map((key) => key.id));
  await writeKeys(next.keys, before.filter((key) => !kept.has(key.id)).map((key) => key.id));
  await SecureStore.setItemAsync(KEYS.onDevice, String(next.onDevice));
  cached = next;
  return next;
}

/** Whether this phone reads bills itself: switched on, with at least one active key. */
export const scansOnDevice = (settings: BillScanSettings) => onDeviceScanAvailable && settings.onDevice && settings.keys.some((key) => key.enabled && !!key.apiKey);

/** Whether a scan would find a key to use right now (none blocked by a limit or refusal). */
export const hasUsableKey = (settings: BillScanSettings, blocks: Parameters<typeof usableKeys>[1], now: number) => usableKeys(settings.keys, blocks, now).length > 0;
