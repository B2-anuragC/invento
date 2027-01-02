// Asks the phone to confirm its owner with its own lock: fingerprint or face
// where set up, otherwise the PIN, pattern or password. A phone with no lock
// at all is not asked anything.
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

import { noLockSet, UNLOCK_FAILED_MESSAGE, unlockFailureMessage } from './cost-visibility-core';

export type UnlockResult = { ok: true } | { ok: false; message: string | null };

export async function confirmWithDeviceLock(promptMessage: string): Promise<UnlockResult> {
  // A browser has no device lock to ask.
  if (Platform.OS === 'web') return { ok: true };
  try {
    // A phone with no screen lock has nothing to ask: the switch works straight away.
    if ((await LocalAuthentication.getEnrolledLevelAsync()) === LocalAuthentication.SecurityLevel.NONE) return { ok: true };
    const result = await LocalAuthentication.authenticateAsync({ promptMessage, cancelLabel: 'Cancel', disableDeviceFallback: false });
    return result.success || noLockSet(result.error) ? { ok: true } : { ok: false, message: unlockFailureMessage(result.error) };
  } catch {
    return { ok: false, message: UNLOCK_FAILED_MESSAGE };
  }
}
