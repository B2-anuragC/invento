// The phone's own "show purchase prices" switch: see cost-visibility-core.ts.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';

const STORE = 'invento.device.showPurchasePrices';

let shown = false;
let loading: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

/** Whether purchase prices are switched on for this phone. Off until someone switches them on. */
export function costsShownOnDevice(): Promise<boolean> {
  loading ??= AsyncStorage.getItem(STORE)
    .then((saved) => { shown = saved === 'yes'; listeners.forEach((listener) => listener()); return shown; })
    .catch(() => false);
  return loading;
}

export async function setCostsShownOnDevice(next: boolean): Promise<void> {
  await costsShownOnDevice();
  if (next) await AsyncStorage.setItem(STORE, 'yes'); else await AsyncStorage.removeItem(STORE);
  shown = next;
  loading = Promise.resolve(next);
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const current = () => shown;

export function useCostsShownOnDevice(): boolean {
  useEffect(() => { void costsShownOnDevice(); }, []);
  return useSyncExternalStore(subscribe, current, current);
}
