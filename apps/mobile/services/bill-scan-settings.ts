// Bill scan settings for this phone: read bills here with Gemini (the person's
// own key), or send them to the server as before. Kept in the phone's secure
// storage, never uploaded; phones only (web has no secure storage).
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { DEFAULT_GEMINI_MODEL } from '@invento/shared';

export type BillScanSettings = {
  /** On: the phone sends the photo straight to Gemini. Off: the server reads it. */
  onDevice: boolean;
  geminiApiKey: string;
  geminiModel: string;
};

/**
 * Models offered in the picker; anything else can still be typed under "Other".
 * The default comes first. Use "Test key" to confirm a model works with the key.
 */
export const GEMINI_MODEL_CHOICES: readonly string[] = [...new Set([DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'])];

/** Whether the model is one of the picker's choices (otherwise it shows under "Other"). */
export const isKnownGeminiModel = (model: string) => GEMINI_MODEL_CHOICES.includes(model.trim());

const KEYS = { onDevice: 'invento.billScan.onDevice', apiKey: 'invento.billScan.geminiApiKey', model: 'invento.billScan.geminiModel' } as const;

export const DEFAULT_BILL_SCAN_SETTINGS: BillScanSettings = { onDevice: false, geminiApiKey: '', geminiModel: DEFAULT_GEMINI_MODEL };

/** Scanning on the phone is offered on Android and iOS only. */
export const onDeviceScanAvailable = Platform.OS !== 'web';

let cached: BillScanSettings | null = null;

export async function loadBillScanSettings(): Promise<BillScanSettings> {
  if (!onDeviceScanAvailable) return DEFAULT_BILL_SCAN_SETTINGS;
  if (cached) return cached;
  const [onDevice, apiKey, model] = await Promise.all([KEYS.onDevice, KEYS.apiKey, KEYS.model].map((key) => SecureStore.getItemAsync(key).catch(() => null)));
  cached = { onDevice: onDevice === 'true', geminiApiKey: apiKey ?? '', geminiModel: model?.trim() || DEFAULT_GEMINI_MODEL };
  return cached;
}

export async function saveBillScanSettings(settings: BillScanSettings): Promise<BillScanSettings> {
  if (!onDeviceScanAvailable) throw new Error('Scanning on the phone is available in the Android and iOS apps.');
  const next = { onDevice: settings.onDevice, geminiApiKey: settings.geminiApiKey.trim(), geminiModel: settings.geminiModel.trim() || DEFAULT_GEMINI_MODEL };
  const problem = billScanSettingsError(next);
  if (problem) throw new Error(problem);
  await SecureStore.setItemAsync(KEYS.onDevice, String(next.onDevice));
  if (next.geminiApiKey) await SecureStore.setItemAsync(KEYS.apiKey, next.geminiApiKey);
  else await SecureStore.deleteItemAsync(KEYS.apiKey);
  await SecureStore.setItemAsync(KEYS.model, next.geminiModel);
  cached = next;
  return next;
}

/** Why these settings can't be saved, or ''. */
export function billScanSettingsError(settings: BillScanSettings): string {
  if (settings.onDevice && !settings.geminiApiKey.trim()) return 'Enter your Gemini API key to scan on this phone.';
  if (/\s/.test(settings.geminiApiKey.trim())) return 'The API key cannot contain spaces.';
  if (!/^[A-Za-z0-9._-]+$/.test(settings.geminiModel.trim() || DEFAULT_GEMINI_MODEL)) return 'Enter a model name such as gemini-3.5-flash-lite.';
  return '';
}

/** Whether this phone reads bills itself: switched on, with a key. */
export const scansOnDevice = (settings: BillScanSettings) => onDeviceScanAvailable && settings.onDevice && !!settings.geminiApiKey;
