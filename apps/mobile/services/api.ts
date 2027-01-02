import { randomUUID } from 'expo-crypto';
import type { PurchaseEditInput, SaleEditInput } from './bill-edit';
import { DEFAULT_ROLE_PERMISSIONS, PASSWORD_RULE_MESSAGE, permissionDeniedMessage, planStockAdjustment, type AluminiumAccount, type AluminiumFinishChange, type AluminiumFinishRecord, type EffectiveAccess, type Permission, type GstTaxType, type StockAdjustmentInput } from '@invento/shared';
import { isDeviceOnly, LOCAL_ONLY } from './runtime-mode';
import { deleteLocalBusiness, deleteLocalDatabase, guestJournal, localRequest, localSession } from './local-api';
import { newUploadState, uploadDifferences, uploadGuestJournal, uploadSummary, type GuestUploadState } from './guest-upload';
import { deleteOfflineState, readOfflineState, writeOfflineState } from './offline-storage';
import type { OfflineSnapshot } from './offline-model';
import { planAdjustment, planBillEdit, planBillReturn, planBusinessDetails, planCancel, planPayment, planPricingAccess, type PlannedAction } from './offline-actions';
import { SERVER_CHECK_TIMEOUT_MS, serverIsUp } from './sync-schedule';
import { costsShownOnDevice, setCostsShownOnDevice } from './cost-visibility';
import { accountWithoutCosts, permissionsOnDevice } from './cost-visibility-core';
import { configureFileStorage, resolveUploadPayload, localizeLegacyUploads, resolveLocalFile, whileMovingFiles } from './file-storage';
import type { BillsOnPhoto, LearnedAlias, ProductAliasRecord, SaleBillScan, ScanBox } from '@invento/shared';
import { createSessionLoader } from './session-loader';
import { isServerUnreachable, savedOrLiveAccess } from './access-fallback';
import { ownShopFor } from './own-shop';
export type SellingOption = { id: string; name: string; unit: string; quantity: string; sellingPrice: string; piecesPerUnit?: number };
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { ADJUST_PENDING_MESSAGE } from './stock-adjustment';
import { indiaDate, lowStockRows, rangeStart, todayBillTotals, topProductDays, topProductRows, type LowStockRow, type TopProductRow } from './dashboard-summary';
import { cachedAccess, configureOffline, configureServerCheck, forgetOfflineBusinesses, getSyncStatus, syncOffline, offlineView, saveOfflineAction, saveOfflineCatalog, saveOfflineOpening, saveOfflineTransaction, refreshOfflineSnapshot, rememberConfirmedTransaction } from './offline-catalog';
export { hasOfflineBusiness, syncOffline } from './offline-catalog';
const nativeOffline = Platform.OS !== 'web';

export type ApiUser = {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  avatarUrl?: string | null;
};

export type AppSession = {
  accessToken: string;
  refreshToken: string;
  businessId: string;
  businessName?: string;
  user: ApiUser;
  /** A guest's shop lives only on this device until they create an account or sign in. */
  mode?: 'guest';
};

export type LoginResponse = {
  accessToken: string;
  refreshToken: string;
  user: ApiUser;
};

export type DashboardSummary = {
  date: string;
  timezone: string;
  todaySales: string | number;
  todayPurchases: string | number | null;
  saleCount: number;
  purchaseCount: number;
  productCount: number;
  lowStockCount: number;
  recentTransactions: Array<{
    id: string;
    productId: string;
    type: string;
    quantity: string | number;
    balanceAfter: string | number;
    createdAt: string;
    note?: string | null;
    product?: {
      name: string;
      sku: string;
      unit: string;
  piecesPerUnit?: number | null;
  sellingOptions?: SellingOption[];
  gstRate?: string;
    };
  }>;
};

export type ProductImage = { imageOriginal: string; imageThumbnail: string };

export type ProductRecord = {
  images?: ProductImage[];
  imageThumbnail?: string | null;
  imageOriginal?: string | null;
  revision?: number;
  syncState?: string;
  id: string;
  businessId: string;
  name: string;
  sku: string;
  barcode?: string | null;
  category?: string | null;
  /** The kind within the category, e.g. One way under Glass. */
  subcategory?: string | null;
  unit: string;
  piecesPerUnit?: number | null;
  sellingOptions?: SellingOption[];
  gstRate?: string;
  hsnCode?: string | null;
  purchasePrice?: string | null;
  sellingPrice: string;
  minimumStock: string;
  /** Aluminium sections: the finish and the section's name; the price follows the finish's rate when usesFinishRate. */
  finishId?: string | null;
  section?: string | null;
  usesFinishRate?: boolean;
  status: string;
  createdAt: string;
  updatedAt: string;
};

export type ProductInput = {
  images?: ProductImage[];
  imageThumbnail?: string | null;
  imageOriginal?: string | null;
  name: string;
  sku: string;
  barcode?: string;
  category?: string;
  subcategory?: string;
  unit: string;
  piecesPerUnit?: number | null;
  sellingOptions?: SellingOption[];
  gstRate?: string;
  /** Digits only; an empty string clears the code. */
  hsnCode?: string;
  /** Left out when the purchase price is hidden on this phone: the saved one stays. */
  purchasePrice?: string;
  sellingPrice: string;
  minimumStock: string;
  /** Null makes an aluminium section a plain product again. */
  finishId?: string | null;
  section?: string | null;
  usesFinishRate?: boolean;
};

export type CustomerRecord = {
  imageOriginal?: string | null;
  imageThumbnail?: string | null;
  revision?: number;
  updatedAt?: string;
  syncState?: string;
  id: string;
  name: string;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  gstin?: string | null;
  /** The shop's built-in walk-in customer: cannot be edited, sales must be paid in full. */
  isWalkIn?: boolean | null;
  status: string;
};

export type InventoryRecord = {
  productId: string;
  quantity: string | number;
  /** Aluminium sections: pieces (lengths) in stock; null until counted. */
  pieceCount?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  product?: Pick<ProductRecord, 'id' | 'name' | 'sku' | 'unit' | 'status'>;
};

export type InventoryTransactionRecord = {
  productId?: string;
  id: string;
  type: string;
  quantity: string | number;
  balanceAfter: string | number;
  /** Aluminium sections: pieces moved (signed) and left; null when not recorded. */
  pieceCount?: number | null;
  pieceBalanceAfter?: number | null;
  note?: string | null;
  createdAt: string;
};

export type PaymentRecord = { id: string; amount: string | number; method: string; kind: string; paidAt: string };
/** A line of a credit note (sales return) or debit note (purchase return). Amounts are missing on debit notes for roles that cannot see purchase prices. */
export type ReturnNoteItem = { id: string; saleItemId?: string; purchaseItemId?: string; productId: string; quantity: string | number; pieceCount?: number | null; lineTotal?: string | number; discountAmount?: string | number; gstRate?: string | number; taxAmount?: string | number };
/** A credit note (sale) or debit note (purchase): goods that came back, numbered CN/… or DN/…. */
export type ReturnNoteRecord = { id: string; documentNumber: string; returnDate: string; subtotal?: string | number; discountTotal?: string | number; taxTotal?: string | number; total?: string | number; refundAmount?: string | number; refundMethod?: string | null; reason?: string | null; items: ReturnNoteItem[] };
/** What returns did to a bill: the bill keeps its lines and total; these give what went back. */
type BillReturns = { returnedTotal?: string | number; netTotal?: string | number; returns?: ReturnNoteRecord[] };
export type SaleRecord = BillReturns & {
  /** COMPLETED, or CANCELLED with when and why; a cancelled bill keeps its number. */
  status?: string;
  /** Raised by each edit of the items; the edit form sends the revision it was opened at. */
  revision?: number;
  /** When, by whom and why the items were last edited; null when never. */
  editedAt?: string | null;
  editedByUserId?: string | null;
  editReason?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  syncState?: 'pending' | 'conflict';
  syncError?: string;
  referenceImage?: string | null;
  subtotal?: string | number;
  /** Bill-level discount, split across the lines before GST. */
  discountTotal?: string | number;
  discountPercent?: string | number | null;
  taxTotal?: string | number;
  amountPaid?: string | number | null;
  dueDate?: string | null;
  requestId?: string | null;
  payments?: PaymentRecord[];
  id: string;
  invoiceNumber?: string | null;
  documentNumber?: string | null;
  financialYear?: string | null;
  documentSeq?: number | null;
  /** GST details copied onto the sale when it was created; null on older sales. */
  taxType?: GstTaxType | null;
  sellerGstin?: string | null;
  sellerStateCode?: string | null;
  buyerGstin?: string | null;
  placeOfSupply?: string | null;
  /** Whether the sale charged GST; missing on records from before the choice (they did). */
  chargeGst?: boolean;
  saleDate: string;
  total: string | number;
  paymentMethod: string;
  note?: string | null;
  customer: { id: string; name: string; phone?: string | null; address?: string | null; isWalkIn?: boolean };
  items: Array<{ id: string; productId: string; unit?: string | null; sellingOptionId?: string | null; optionName?: string | null; unitsPerOption?: string | number; quantity: string | number; gstRate?: string | number; taxAmount?: string | number; lineTotal?: string | number; discountAmount?: string | number; hsnCode?: string | null; sellingPrice: string | number; returnedQuantity?: string | number; pieceCount?: number | null; returnedPieceCount?: number; product?: { name: string; sku: string; unit: string } }>;
};

export type CreateSaleInput = {
  expectedTotal?: string;
  /** One of these, or neither: rupees up to the subtotal, or a percentage. */
  discountAmount?: string;
  discountPercent?: string;
  /** False: no GST on any line (a Bill of supply). Missing: GST is charged, as for older apps. */
  chargeGst?: boolean;
  referenceImage?: string;
  amountPaid?: string;
  dueDate?: string;
  requestId?: string;
  customerId: string;
  paymentMethod: 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'OTHER';
  saleDate: string;
  items: Array<{ productId: string; unit?: string; sellingOptionId?: string; quantity: string; pieceCount?: number; sellingPrice: string }>;
};

export type SupplierRecord = {
  categories?: string[];
  productIds?: string[];
  revision?: number;
  updatedAt?: string;
  syncState?: string;
  id: string;
  name: string;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  gstin?: string | null;
  status: string;
};

export type FileAttachment = { name: string; mimeType: string; url?: string; thumbnailUrl?: string; base64?: string };

export type PurchaseRecord = BillReturns & {
  /** COMPLETED, or CANCELLED with when and why; a cancelled bill keeps its number. */
  status?: string;
  /** Raised by each edit of the items; the edit form sends the revision it was opened at. */
  revision?: number;
  /** When, by whom and why the items were last edited; null when never. */
  editedAt?: string | null;
  editedByUserId?: string | null;
  editReason?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  syncState?: 'pending' | 'conflict';
  syncError?: string;
  attachment?: FileAttachment | null;
  subtotal?: string | number;
  taxTotal?: string | number;
  /** Whether the supplier charged GST; missing on records from before the choice (they did). */
  chargeGst?: boolean;
  amountPaid?: string | number | null;
  dueDate?: string | null;
  requestId?: string | null;
  payments?: PaymentRecord[];
  id: string;
  invoiceNumber?: string | null;
  documentNumber?: string | null;
  financialYear?: string | null;
  documentSeq?: number | null;
  purchaseDate: string;
  note?: string | null;
  total?: string | number;
  supplier: { id: string; name: string; phone?: string | null; address?: string | null };
  items: Array<{ id: string; productId: string; quantity: string | number; gstRate?: string | number; taxAmount?: string | number; lineTotal?: string | number; purchasePrice?: string | number; returnedQuantity?: string | number; pieceCount?: number | null; returnedPieceCount?: number; product?: { name: string; sku: string; unit: string } }>;
};

export type BusinessUserRecord = {
  id: string;
  role: string;
  createdAt: string;
  user: ApiUser;
};

export type AddedBusinessUserRecord = {
  id: string;
  role: BusinessUserRecord['role'];
  isActive: boolean;
  user: Pick<ApiUser, 'id' | 'name' | 'email'>;
};

export type PricingAccess = {
  permissions?: Permission[];
  membersCanViewPurchasePrice: boolean;
  role: BusinessUserRecord['role'];
};

export type InventoryActivityRecord = InventoryTransactionRecord & {
  product: Pick<ProductRecord, 'id' | 'name' | 'sku' | 'unit'> & { finishId?: string | null };
};

export type CreatePurchaseInput = {
  expectedTotal?: string;
  attachment?: FileAttachment;
  /** False when the supplier charged no GST. Missing: GST is charged, as for older apps. */
  chargeGst?: boolean;
  amountPaid?: string;
  dueDate?: string;
  requestId?: string;
  paymentMethod?: CreateSaleInput['paymentMethod'];
  supplierId: string;
  purchaseDate: string;
  invoiceNumber?: string;
  items: Array<{ productId: string; quantity: string; pieceCount?: number; purchasePrice: string }>;
};

export type BusinessMembership = {
  role: string;
  business: { id: string; name: string; slug: string };
};

export type CreateBusinessInput = {
  name: string;
  slug: string;
};

export const appSession: { current: AppSession | null } = {
  current: null,
};

const SESSION_STORAGE_KEY = LOCAL_ONLY ? 'invento.session.local.v1' : 'invento.session.v1';

export async function persistSession(session: AppSession): Promise<void> {
  const serialized = JSON.stringify(session);
  if (Platform.OS === 'web') {
    if (typeof localStorage !== 'undefined') localStorage.setItem(SESSION_STORAGE_KEY, serialized);
    return;
  }
  await SecureStore.setItemAsync(SESSION_STORAGE_KEY, serialized);
}

export async function restoreSession(): Promise<AppSession | null> {
  try {
    const serialized = Platform.OS === 'web'
      ? typeof localStorage !== 'undefined' ? localStorage.getItem(SESSION_STORAGE_KEY) : null
      : await SecureStore.getItemAsync(SESSION_STORAGE_KEY);
    if (!serialized) return LOCAL_ONLY ? localSession() : null;

    const session: unknown = JSON.parse(serialized);
    if (
      typeof session !== 'object' || session === null ||
      typeof (session as AppSession).accessToken !== 'string' ||
      typeof (session as AppSession).refreshToken !== 'string' ||
      typeof (session as AppSession).businessId !== 'string' ||
      typeof (session as AppSession).user?.id !== 'string'
    ) {
      await clearPersistedSession();
      return null;
    }
    return session as AppSession;
  } catch {
    await clearPersistedSession();
    return null;
  }
}

/** Restores the stored session once per app load; the root layout awaits it before rendering routes. */
export const loadSession = createSessionLoader(restoreSession, appSession);

export async function clearPersistedSession(): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(SESSION_STORAGE_KEY);
    return;
  }
  await SecureStore.deleteItemAsync(SESSION_STORAGE_KEY);
}

const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL?.replace(/\/$/, '') ?? '';
export const getApiServerUrl = () => API_BASE_URL;

let refreshRequest: Promise<AppSession> | null = null;

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function latestSession(session: AppSession): AppSession {
  const current = appSession.current;
  return current?.user.id === session.user.id
    ? { ...session, accessToken: current.accessToken, refreshToken: current.refreshToken, user: current.user }
    : session;
}

function getValidationDetailMessage(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const detail = value as Record<string, unknown>;
  const field = typeof detail.field === 'string' ? detail.field.toLowerCase() : '';
  const message = typeof detail.message === 'string' ? detail.message.toLowerCase() : '';

  if (field === 'password' && message) {
    return 'Password needs at least 8 characters, including an uppercase letter, a lowercase letter, a number, and a symbol.';
  }
  if (field === 'email' && message.includes('email')) return 'Enter a valid email address.';
  if (field === 'name' && /longer than or equal to 2|at least 2/.test(message)) {
    return 'Name must be at least 2 characters.';
  }
  if (field === 'name' && /match|not be empty/.test(message)) return 'Enter your name.';
  return typeof detail.message === 'string' ? detail.message : null;
}

function getErrorMessage(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const messages = value.map(getErrorMessage).filter((message): message is string => Boolean(message));
    return messages.length ? messages.join(', ') : null;
  }
  if (typeof value === 'object' && value !== null) {
    const body = value as Record<string, unknown>;
    const validationMessages = Array.isArray(body.details)
      ? [...new Set(body.details.map(getValidationDetailMessage).filter((message): message is string => Boolean(message)))]
      : [];
    const message = getErrorMessage(body.message);
    if (validationMessages.length && (!message || /validation failed/i.test(message))) {
      return validationMessages.join(' ');
    }
    return message ?? getErrorMessage(body.error);
  }
  return null;
}

/**
 * The server replaces the refresh token on every renewal, so the old one stops
 * working at once. If the new one is not saved, the next app start offers the
 * old one and the person is signed out. Saving is retried, and a session that
 * still could not be saved is saved again before the next request.
 */
let unsavedSession: AppSession | null = null;
async function saveRenewedSession(session: AppSession) {
  for (const wait of [0, 250, 1000]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    try { await persistSession(session); unsavedSession = null; return; } catch { /* retried below */ }
  }
  unsavedSession = session;
}
async function saveUnsavedSession() {
  const pending = unsavedSession;
  // Only the session still in use: a sign-out or account switch since then replaces it.
  if (!pending || appSession.current?.refreshToken !== pending.refreshToken) { unsavedSession = null; return; }
  try { await persistSession(pending); unsavedSession = null; } catch { /* kept for the next request */ }
}

async function renewSession(session: AppSession): Promise<AppSession> {
  if (!refreshRequest) {
    refreshRequest = request<LoginResponse>(
      '/auth/refresh',
      { method: 'POST', body: JSON.stringify({ refreshToken: session.refreshToken }) },
      null,
      false,
    ).then(async (tokens) => {
      const current = appSession.current;
      const refreshed = { ...(current?.user.id === session.user.id ? current : session), ...tokens };
      appSession.current = refreshed;
      // A device storage failure must not invalidate successfully rotated tokens: keep them and save again later.
      await saveRenewedSession(refreshed);
      return refreshed;
    }).finally(() => {
      refreshRequest = null;
    });
  }
  return refreshRequest;
}

const authorizationListeners = new Set<() => void>();
export function subscribeAuthorizationInvalidation(listener: () => void) { authorizationListeners.add(listener); return () => { authorizationListeners.delete(listener); }; }
async function request<T>(
  path: string,
  options: RequestInit = {},
  session?: AppSession | null,
  canRefresh = true,
): Promise<T> {
  if (isDeviceOnly(session)) return localRequest<T>(path, options, session);
  if (!API_BASE_URL) throw new Error('Set EXPO_PUBLIC_API_URL to the API address before using server mode.');
  if (unsavedSession) await saveUnsavedSession();
  if (session) session = latestSession(session);
  if (session && path !== '/files' && typeof options.body === 'string') options = { ...options, body: JSON.stringify(await resolveUploadPayload(JSON.parse(options.body), session)) };
  const headers = new Headers(options.headers ?? {});
  headers.set('Accept', 'application/json');
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (session?.accessToken) {
    headers.set('Authorization', `Bearer ${session.accessToken}`);
  }
  if (session?.businessId) {
    headers.set('X-Business-Id', session.businessId);
  }

  // console.log('[API request]', options.method ?? 'GET', `${API_BASE_URL}${path}`);

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  // console.log('[API response]', response.status, response.url);

  const text = await response.text();
  let payload: any = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { message: text || 'Request failed.' };
  }

  if (response.status === 401 && session?.refreshToken && canRefresh && path !== '/auth/refresh') {
    let refreshed: AppSession;
    try {
      const current = latestSession(session);
      refreshed = current.accessToken !== session.accessToken ? current : await renewSession(current);
    } catch (refreshError) {
      if (refreshError instanceof ApiError && refreshError.status === 401) {
        appSession.current = null;
        await clearPersistedSession().catch(() => undefined);
        throw new Error('Your session expired. Please sign in again.');
      }
      throw new Error('Could not renew your session. Check your connection and try again.');
    }
    return request<T>(path, options, refreshed, false);
  }

  if (!response.ok) {
    if (response.status === 403 || response.status === 401) authorizationListeners.forEach(listener => listener());
    throw new ApiError(getErrorMessage(payload?.error) ?? getErrorMessage(payload?.message) ?? 'Request failed.', response.status);
  }

  return payload?.data ?? payload;
}

export async function loginWithEmail(email: string, password: string): Promise<LoginResponse> {
  return request<LoginResponse>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function registerWithEmail(input: {
  name: string;
  email: string;
  password: string;
  phone?: string;
}): Promise<LoginResponse> {
  return request<LoginResponse>('/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateProfile(
  session: AppSession,
  input: { name: string; phone?: string },
): Promise<ApiUser> {
  return request<ApiUser>('/auth/me', {
    method: 'PATCH',
    body: JSON.stringify(input),
  }, session);
}

/** Opens the guest shop on this device (or shop setup the first time); nothing is sent to a server. */
export async function startGuestSession(): Promise<AppSession> {
  const session: AppSession = { ...(await localSession()), mode: 'guest' };
  appSession.current = session;
  await persistSession(session);
  return session;
}

/** Deletes the guest shop and everything saved with it on this device, then signs the guest out. */
export async function deleteGuestShop(session: AppSession): Promise<void> {
  if (!isDeviceOnly(session)) throw new Error('Only a guest shop can be deleted from this device.');
  const businessIds = await deleteLocalDatabase();
  await forgetOfflineBusinesses(session.user.id, [...businessIds, '']);
  appSession.current = null;
  await clearPersistedSession();
}

/** What a guest shop holds, for the screen that moves it to an account. */
export async function guestShopSummary(guest: AppSession) {
  const snapshot = await localRequest<OfflineSnapshot>('/sync/snapshot', { method: 'GET' }, guest);
  return { name: snapshot.business.name, ...uploadSummary(snapshot) };
}

const uploadKey = (guest: AppSession, account: AppSession) => `invento.guest-upload.v1:${guest.businessId}:${account.user.id}`;

/**
 * Moves the open guest shop to an account as a new shop: the device's journal
 * is sent in order (see guest-upload.ts), progress is saved after each step so
 * a failed upload continues where it stopped, and the account's copy is
 * compared with the phone's. When they match, the app switches to the new shop
 * and the guest copy is deleted; when they differ, the guest copy is kept and
 * the differences are returned.
 */
export async function moveGuestShopToAccount(guest: AppSession, account: AppSession, onProgress: (done: number, total: number, label: string) => void): Promise<{ session: AppSession; differences: string[] }> {
  if (guest.mode !== 'guest' || !guest.businessId) throw new Error('Open the guest shop to move it to an account.');
  if (isDeviceOnly(account)) throw new Error('Sign in to an account first.');
  // Changes still in the phone's outbox go into the guest shop first.
  await syncOffline(guest, true);
  if (getSyncStatus().conflicts > 0) throw new Error('Some changes on this phone need attention. Open Sync status in Profile to retry or discard them, then move the shop.');
  if (getSyncStatus().pending > 0) throw new Error('Some changes are still being saved on this phone. Try again in a moment.');
  const entries = await guestJournal(guest.businessId);
  if (entries[0]?.path !== '/businesses' || entries[0].method !== 'POST') throw new Error('This shop has no record of its changes on this phone, so it cannot be moved to an account.');
  const device = await localRequest<OfflineSnapshot>('/sync/snapshot', { method: 'GET' }, guest);
  const key = uploadKey(guest, account);
  const saved = await readOfflineState(key);
  let state: GuestUploadState = saved ? JSON.parse(saved) : newUploadState(guest.businessId);

  // While uploading, the account is the app's session, so a renewed token is kept for it.
  appSession.current = account;
  try {
    // Photos and attachments saved in the guest shop go up with the account's session.
    state = await whileMovingFiles({ userId: guest.user.id, businessId: guest.businessId }, () => uploadGuestJournal({
      entries,
      state,
      send: (upload, businessId) => request(upload.path, { method: upload.method, ...(upload.body ? { body: JSON.stringify(upload.body) } : {}) }, { ...(appSession.current ?? account), businessId: businessId ?? '' }),
      save: (next) => writeOfflineState(key, JSON.stringify(next)),
      onProgress,
      localLines: (billId) => [...device.sales, ...device.purchases].find((bill) => bill.id === billId)?.items as { id: string; productId: string; quantity: string }[] | undefined,
    }));
  } catch (error) {
    appSession.current = guest;
    throw error;
  }
  const differences = uploadDifferences(device, state);
  const session: AppSession = { ...(appSession.current ?? account), businessId: state.businessId!, businessName: device.business.name };
  delete session.mode;
  appSession.current = session;
  await persistSession(session);
  await refreshOfflineSnapshot(session).catch(() => undefined);
  if (!differences.length) {
    await deleteLocalBusiness(guest.businessId);
    await forgetOfflineBusinesses(guest.user.id, [guest.businessId]);
    await deleteOfflineState(key);
  }
  return { session, differences };
}

export async function logoutSession(session: AppSession): Promise<void> {
  try {
    // A guest has no server session; their shop stays on the device.
    if (!isDeviceOnly(session)) await request('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: session.refreshToken }),
    });
  } finally {
    appSession.current = null;
    // The next person to sign in on this phone starts with purchase prices hidden.
    await setCostsShownOnDevice(false).catch(() => undefined);
    await clearPersistedSession();
  }
}

export type DeletedAccount = { deleted: true; shops: { businessId: string; name: string; outcome: 'deleted' | 'left' }[] };
/**
 * Deletes the signed-in account on the server (it asks for the password),
 * then removes everything this phone kept for it, unsynced changes included,
 * and signs out. Needs a connection: the account lives on the server.
 */
/**
 * Changes the account's password. Other devices are signed out at once; this
 * phone gets a new session from the server and stays signed in.
 */
export async function changePassword(session: AppSession, currentPassword: string, newPassword: string): Promise<void> {
  if (isDeviceOnly(session)) throw new Error('A guest shop has no account or password.');
  let tokens: LoginResponse;
  try {
    tokens = await request<LoginResponse>('/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }, session);
  } catch (error) {
    if (isServerUnreachable(error)) throw new Error('Changing your password needs a connection. Try again when you are online.');
    // The server's check of the new password names the field; say what it needs instead.
    if (error instanceof Error && /newPassword/.test(error.message)) throw new Error(PASSWORD_RULE_MESSAGE);
    throw error;
  }
  const current = appSession.current;
  const renewed = { ...(current?.user.id === session.user.id ? current : session), accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
  appSession.current = renewed;
  await saveRenewedSession(renewed);
}

export async function deleteAccount(session: AppSession, password: string): Promise<DeletedAccount> {
  if (isDeviceOnly(session)) throw new Error('A guest shop has no account. Use Delete guest shop instead.');
  let result: DeletedAccount;
  try {
    result = await request<DeletedAccount>('/auth/delete-account', { method: 'POST', body: JSON.stringify({ password }) }, session);
  } catch (error) {
    if (isServerUnreachable(error)) throw new Error('Deleting your account needs a connection. Try again when you are online.');
    throw error;
  }
  const businessIds = [...new Set([session.businessId, ...result.shops.map((shop) => shop.businessId)].filter((id): id is string => Boolean(id)))];
  if (nativeOffline) await forgetOfflineBusinesses(session.user.id, businessIds).catch(() => undefined);
  appSession.current = null;
  await clearPersistedSession();
  return result;
}

export async function fetchBusinesses(session: AppSession): Promise<BusinessMembership[]> {
  return request<BusinessMembership[]>('/businesses', { method: 'GET' }, session);
}

export async function createBusiness(
  session: AppSession,
  input: CreateBusinessInput,
): Promise<{ id: string; name: string; slug: string }> {
  return request<{ id: string; name: string; slug: string }>('/businesses', {
    method: 'POST',
    body: JSON.stringify(input),
  }, session).catch((error: unknown) => ownShopFor(input.slug, error, () => fetchBusinesses(session)));
}

export async function fetchDashboardSummary(session: AppSession): Promise<DashboardSummary> {
  await assertClientPermission(session, 'reports.view');
  if (nativeOffline) {
    const view = await offlineView(session);
    const today = indiaDate(Date.now());
    // Like the server's summary: completed bills only, net of returns.
    const sales = todayBillTotals(view.sales, (sale) => sale.saleDate, today);
    const purchases = todayBillTotals(view.purchases, (purchase) => purchase.purchaseDate, today);
    const canViewCosts = !!view.access.permissions?.includes('pricing.view');
    return { date: today, timezone: 'Asia/Kolkata', todaySales: sales.total, todayPurchases: canViewCosts ? purchases.total : null, saleCount: sales.count, purchaseCount: purchases.count, productCount: view.products.filter((product) => product.status === 'ACTIVE').length, lowStockCount: view.products.filter((product) => product.status === 'ACTIVE' && Number(view.inventory.find((stock) => stock.productId === product.id)?.quantity ?? 0) < Number((product as ProductRecord).minimumStock)).length, recentTransactions: view.inventoryActivity.slice(0, 10).map((record) => ({ ...record, productId: record.productId ?? record.product.id })) };
  }
  return request<DashboardSummary>('/dashboard/summary', { method: 'GET' }, session);
}

/** Active products below their minimum stock, by name (the first `limit`). */
export async function fetchLowStock(session: AppSession, limit = 5): Promise<LowStockRow[]> {
  await assertClientPermission(session, 'reports.view');
  if (nativeOffline) { const view = await offlineView(session); return lowStockRows(view.products as ProductRecord[], view.inventory, limit); }
  return request<LowStockRow[]>(`/dashboard/low-stock?limit=${limit}`, { method: 'GET' }, session);
}

/** Best-selling products by revenue over the last `topProductDays` days, net of discounts and returns. */
export async function fetchTopProducts(session: AppSession, limit = 5): Promise<TopProductRow[]> {
  await assertClientPermission(session, 'reports.view');
  const to = indiaDate(Date.now());
  const from = rangeStart(to, topProductDays);
  if (nativeOffline) { const view = await offlineView(session); return topProductRows(view.sales, view.products as ProductRecord[], from, to, limit); }
  return (await request<{ items: TopProductRow[] }>(`/dashboard/top-products?from=${from}&to=${to}&limit=${limit}`, { method: 'GET' }, session)).items;
}

export async function fetchProducts(
  session: AppSession,
  query: { search?: string; status?: 'ACTIVE' | 'INACTIVE'; category?: string } = {},
): Promise<ProductRecord[]> {
  await assertClientPermission(session, 'products.view');
  if (nativeOffline) { const view = await offlineView(session); return (view.products as ProductRecord[]).filter((product) => product.status === (query.status ?? 'ACTIVE') && (!query.category || product.category === query.category) && (!query.search?.trim() || [product.name, product.sku, product.barcode, product.category].some((field) => field?.toLowerCase().includes(query.search!.trim().toLowerCase())))).sort((a, b) => a.name.localeCompare(b.name)); }
  const params = new URLSearchParams();
  if (query.search?.trim()) params.set('search', query.search.trim());
  if (query.status) params.set('status', query.status);
  if (query.category) params.set('category', query.category);
  const suffix = params.size ? `?${params.toString()}` : '';
  return request<ProductRecord[]>(`/products${suffix}`, { method: 'GET' }, session);
}

export async function fetchProductCategories(session: AppSession): Promise<string[]> {
  await assertClientPermission(session, 'products.view');
  if (nativeOffline) return [...new Set((await offlineView(session)).products.filter((product) => product.status === 'ACTIVE').map((product) => (product as ProductRecord).category).filter((value): value is string => Boolean(value)))].sort();
  return request<string[]>('/products/categories', { method: 'GET' }, session);
}

export async function fetchProduct(session: AppSession, productId: string): Promise<ProductRecord> {
  await assertClientPermission(session, 'products.view');
  if (nativeOffline) { const product = (await offlineView(session)).products.find((record) => record.id === productId); if (!product) throw new Error('Product not downloaded to this device.'); return product as ProductRecord; }
  return request<ProductRecord>(`/products/${encodeURIComponent(productId)}`, { method: 'GET' }, session);
}

/** A product just saved on the phone, as this person may see it: the saved copy still carries its purchase price. */
async function savedProduct(session: AppSession, saving: Promise<unknown>): Promise<ProductRecord> {
  const product = await saving as ProductRecord;
  if ((await fetchEffectiveAccess(session)).permissions.includes('pricing.view')) return product;
  const { purchasePrice: _hidden, ...visible } = product;
  return visible;
}

export async function createProduct(session: AppSession, input: ProductInput): Promise<ProductRecord> {
  await assertClientPermission(session, 'products.create');
  if (nativeOffline) return savedProduct(session, saveOfflineCatalog(session, 'products', { ...input }));
  return request<ProductRecord>('/products', {
    method: 'POST',
    body: JSON.stringify(input),
  }, session);
}

export async function updateProduct(
  session: AppSession,
  productId: string,
  input: Partial<ProductInput> & { status?: 'ACTIVE' | 'INACTIVE' },
): Promise<ProductRecord> {
  if (input.status === 'INACTIVE') await assertClientPermission(session, 'products.delete');
  await assertClientPermission(session, 'products.update');
  if (nativeOffline) return savedProduct(session, saveOfflineCatalog(session, 'products', { ...input }, productId));
  return request<ProductRecord>(`/products/${encodeURIComponent(productId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  }, session);
}

export async function deactivateProduct(session: AppSession, productId: string): Promise<ProductRecord> {
  await assertClientPermission(session, 'products.delete');
  if (nativeOffline) return savedProduct(session, saveOfflineCatalog(session, 'products', { status: 'INACTIVE' }, productId));
  return request<ProductRecord>(`/products/${encodeURIComponent(productId)}`, { method: 'DELETE' }, session);
}

export async function fetchProductStock(session: AppSession, productId: string): Promise<InventoryRecord> {
  await assertClientPermission(session, 'inventory.view');
  if (nativeOffline) return (await offlineView(session)).inventory.find((record) => record.productId === productId) ?? { productId, quantity: '0', createdAt: null, updatedAt: null };
  return request<InventoryRecord>(`/products/${encodeURIComponent(productId)}/stock`, { method: 'GET' }, session);
}

export async function fetchProductTransactions(
  session: AppSession,
  productId: string,
): Promise<InventoryTransactionRecord[]> {
  await assertClientPermission(session, 'inventory.view');
  if (nativeOffline) return (await offlineView(session)).inventoryActivity.filter((record) => record.productId === productId || record.product.id === productId);
  return request<InventoryTransactionRecord[]>(
    `/products/${encodeURIComponent(productId)}/transactions`,
    { method: 'GET' },
    session,
  );
}

const NEEDS_CONNECTION = 'needs a connection. Try again when you are online.';
/** Runs an aluminium request that needs the server (or this device's own shop), saying plainly when it cannot. */
async function aluminiumRequest<T>(session: AppSession, path: string, options: RequestInit, what: string): Promise<T> {
  // Changes still waiting on this phone go first, so the server works with the same sections and stock.
  if (nativeOffline) await syncOffline(session, true).catch(() => undefined);
  try {
    return await request<T>(path, options, session);
  } catch (error) {
    if (isServerUnreachable(error)) throw new Error(`${what} ${NEEDS_CONNECTION}`);
    if (error instanceof ApiError && error.status === 404 && /^Cannot /.test(error.message)) throw new Error('The server does not have aluminium sections yet. Update it, then try again.');
    throw error;
  }
}

/** The shop's aluminium finishes with their rates per kg, in the shop's order. */
export async function fetchFinishes(session: AppSession): Promise<AluminiumFinishRecord[]> {
  await assertClientPermission(session, 'products.view');
  const finishes = nativeOffline ? (await offlineView(session)).aluminiumFinishes ?? [] : await request<AluminiumFinishRecord[]>('/aluminium/finishes', { method: 'GET' }, session);
  return [...finishes].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

export async function createFinish(session: AppSession, input: { id: string; name: string; sellingRate: string }): Promise<AluminiumFinishRecord> {
  await assertClientPermission(session, 'pricing.manage');
  const finish = await aluminiumRequest<AluminiumFinishRecord>(session, '/aluminium/finishes', { method: 'POST', body: JSON.stringify(input) }, 'Adding a finish');
  if (nativeOffline) await refreshOfflineSnapshot(session);
  return finish;
}

/** Changes a finish; a new rate becomes the price of every section that follows it. */
export async function updateFinish(session: AppSession, id: string, input: { name?: string; sellingRate?: string; status?: 'ACTIVE' | 'INACTIVE' }): Promise<AluminiumFinishChange> {
  await assertClientPermission(session, 'pricing.manage');
  const finish = await aluminiumRequest<AluminiumFinishChange>(session, `/aluminium/finishes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }, 'Changing a finish');
  if (nativeOffline) await refreshOfflineSnapshot(session);
  return finish;
}

/** The kg account for a range of India days. The phone holds only recent stock history, so it comes from the server. */
export async function fetchAluminiumAccount(session: AppSession, range: { from: string; to: string }): Promise<AluminiumAccount> {
  await assertClientPermission(session, 'inventory.view');
  const account = await aluminiumRequest<AluminiumAccount>(session, `/aluminium/account?from=${range.from}&to=${range.to}`, { method: 'GET' }, 'The kg account');
  return (await costsShownOnDevice()) ? account : accountWithoutCosts(account);
}

export async function recordOpeningStock(
  session: AppSession,
  productId: string,
  quantity: string,
  /** Aluminium sections: pieces in the opening stock. */
  pieceCount?: number,
): Promise<InventoryRecord> {
  await assertClientPermission(session, 'inventory.adjust');
  if (nativeOffline) return saveOfflineOpening(session, productId, quantity, pieceCount);
  return request<InventoryRecord>('/inventory/opening-stock', {
    method: 'POST',
    body: JSON.stringify({ productId, quantity, pieceCount }),
  }, session);
}

export async function fetchCustomers(session: AppSession): Promise<CustomerRecord[]> {
  await assertClientPermission(session, 'customers.view');
  if (nativeOffline) return (await offlineView(session)).customers.filter((record) => record.status === 'ACTIVE').sort((a, b) => a.name.localeCompare(b.name)) as CustomerRecord[];
  return request<CustomerRecord[]>('/customers', { method: 'GET' }, session);
}

export async function createCustomer(
  session: AppSession,
  input: string | { imageOriginal?: string | null; imageThumbnail?: string | null; name: string; contactName?: string; phone?: string; email?: string; address?: string; gstin?: string },
): Promise<CustomerRecord> {
  await assertClientPermission(session, 'customers.create');
  if (nativeOffline) return await saveOfflineCatalog(session, 'customers', typeof input === 'string' ? { name: input } : { ...input }) as CustomerRecord;
  const body = typeof input === 'string' ? { name: input } : input;
  return request<CustomerRecord>(
    '/customers',
    { method: 'POST', body: JSON.stringify(body) },
    session,
  );
}

export async function fetchCustomer(session: AppSession, customerId: string): Promise<CustomerRecord> {
  await assertClientPermission(session, 'customers.view');
  if (nativeOffline) { const record = (await offlineView(session)).customers.find((record) => record.id === customerId); if (!record) throw new Error('Customer not downloaded to this device.'); return record as CustomerRecord; }
  return request<CustomerRecord>(`/customers/${encodeURIComponent(customerId)}`, { method: 'GET' }, session);
}

export async function updateCustomer(
  session: AppSession,
  customerId: string,
  input: Partial<Pick<CustomerRecord, 'name' | 'contactName' | 'phone' | 'email' | 'address' | 'gstin' | 'status' | 'imageOriginal' | 'imageThumbnail'>>,
): Promise<CustomerRecord> {
  if (input.status === 'INACTIVE') await assertClientPermission(session, 'customers.delete');
  await assertClientPermission(session, 'customers.update');
  if (nativeOffline) return await saveOfflineCatalog(session, 'customers', { ...input }, customerId) as CustomerRecord;
  return request<CustomerRecord>(`/customers/${encodeURIComponent(customerId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  }, session);
}

export async function fetchInventory(session: AppSession): Promise<InventoryRecord[]> {
  await assertClientPermission(session, 'inventory.view');
  // Phones read their own copy; the scheduled sync keeps it fresh.
  if (nativeOffline) return (await offlineView(session)).inventory;
  return request<InventoryRecord[]>('/inventory', { method: 'GET' }, session);
}

export async function fetchSales(session: AppSession, query: { customerId?: string } = {}): Promise<SaleRecord[]> {
  await assertClientPermission(session, 'sales.view');
  if (nativeOffline) return (await offlineView(session)).sales.filter((sale) => !query.customerId || sale.customer.id === query.customerId);
  const params = new URLSearchParams();
  if (query.customerId) params.set('customerId', query.customerId);
  const suffix = params.size ? `?${params.toString()}` : '';
  return request<SaleRecord[]>(`/sales${suffix}`, { method: 'GET' }, session);
}

export async function fetchSale(session: AppSession, saleId: string): Promise<SaleRecord> {
  await assertClientPermission(session, 'sales.view');
  if (nativeOffline) { const sale = (await offlineView(session)).sales.find((record) => record.id === saleId || (saleId.startsWith('local_') && record.requestId === saleId.slice(6))); if (sale) return sale; }
  return request<SaleRecord>(`/sales/${encodeURIComponent(saleId)}`, { method: 'GET' }, session);
}

export async function fetchInventoryActivity(session: AppSession): Promise<InventoryActivityRecord[]> {
  await assertClientPermission(session, 'inventory.view');
  if (nativeOffline) return (await offlineView(session)).inventoryActivity;
  return request<InventoryActivityRecord[]>('/inventory/activity', { method: 'GET' }, session);
}

/**
 * Saves a sale. `learnedAliases` are names confirmed on a scanned bill: phones
 * queue them with the sale and send them once it syncs; the web sends them
 * right after. They never block the sale.
 */
export async function createSale(session: AppSession, input: CreateSaleInput, learnedAliases: LearnedAlias[] = []): Promise<SaleRecord> {
  await assertClientPermission(session, 'sales.create');
  if (nativeOffline) { try { return await saveOfflineTransaction(session, 'sale', input, learnedAliases) as SaleRecord; } catch (error) { throw new ApiError(error instanceof Error ? error.message : 'Could not save this bill on your device.', 422); } }
  const saved = await request<SaleRecord>('/sales', {
    method: 'POST',
    body: JSON.stringify(input),
  }, session);
  if (nativeOffline) { await rememberConfirmedTransaction(session, 'sale', saved).catch(() => undefined); await refreshOfflineSnapshot(session); }
  if (learnedAliases.length) await request('/product-aliases/learn', { method: 'POST', body: JSON.stringify({ aliases: learnedAliases }) }, session).catch(() => undefined);
  return saved;
}

/** The shop's other names for its products: the device copy on phones (works offline), the server on the web. */
export async function fetchProductAliases(session: AppSession): Promise<ProductAliasRecord[]> {
  if (nativeOffline) return (await offlineView(session)).productAliases ?? [];
  return request<ProductAliasRecord[]>('/product-aliases', {}, session);
}

/**
 * Reads a photographed handwritten sale bill on the server (AI) and returns
 * proposed lines. It saves nothing, needs a connection, and is unavailable on a
 * device-only shop.
 */
async function uploadedBillPhoto(session: AppSession, image: string): Promise<string> {
  await assertClientPermission(session, 'sales.create');
  if (isDeviceOnly(session)) throw new ApiError('Bill scanning needs an online shop. Create an account to use it.', 400);
  return image.startsWith('file:') ? (await resolveLocalFile(image, session)).url : image;
}

/** The separate bills on a photographed page, found before any of them is read. */
export async function findSaleBills(session: AppSession, image: string): Promise<BillsOnPhoto> {
  return request<BillsOnPhoto>('/sale-scans/bills', { method: 'POST', body: JSON.stringify({ image: await uploadedBillPhoto(session, image) }) }, session);
}

/** Reads the bill on the photo; with `region`, only that part of it (the chosen bill). */
export async function scanSaleBill(session: AppSession, image: string, region?: ScanBox): Promise<SaleBillScan> {
  return request<SaleBillScan>('/sale-scans', { method: 'POST', body: JSON.stringify({ image: await uploadedBillPhoto(session, image), ...(region ? { region } : {}) }) }, session);
}

export async function fetchSuppliers(session: AppSession): Promise<SupplierRecord[]> {
  await assertClientPermission(session, 'suppliers.view');
  if (nativeOffline) return (await offlineView(session)).suppliers.filter((record) => record.status === 'ACTIVE').sort((a, b) => a.name.localeCompare(b.name)) as SupplierRecord[];
  return request<SupplierRecord[]>('/suppliers', { method: 'GET' }, session);
}

export async function createSupplier(
  session: AppSession,
  input: string | { imageOriginal?: string | null; imageThumbnail?: string | null; name: string; contactName?: string; phone?: string; email?: string; address?: string; gstin?: string; categories?: string[]; productIds?: string[] },
): Promise<SupplierRecord> {
  await assertClientPermission(session, 'suppliers.create');
  if (nativeOffline) return await saveOfflineCatalog(session, 'suppliers', typeof input === 'string' ? { name: input } : { ...input }) as SupplierRecord;
  const body = typeof input === 'string' ? { name: input } : input;
  return request<SupplierRecord>(
    '/suppliers',
    { method: 'POST', body: JSON.stringify(body) },
    session,
  );
}

export async function fetchSupplier(session: AppSession, supplierId: string): Promise<SupplierRecord> {
  await assertClientPermission(session, 'suppliers.view');
  if (nativeOffline) { const record = (await offlineView(session)).suppliers.find((record) => record.id === supplierId); if (!record) throw new Error('Supplier not downloaded to this device.'); return record as SupplierRecord; }
  return request<SupplierRecord>(`/suppliers/${encodeURIComponent(supplierId)}`, { method: 'GET' }, session);
}

export async function updateSupplier(
  session: AppSession,
  supplierId: string,
  input: Partial<Pick<SupplierRecord, 'name' | 'contactName' | 'phone' | 'email' | 'address' | 'gstin' | 'status' | 'categories' | 'productIds'>>,
): Promise<SupplierRecord> {
  if (input.status === 'INACTIVE') await assertClientPermission(session, 'suppliers.delete');
  await assertClientPermission(session, 'suppliers.update');
  if (nativeOffline) return await saveOfflineCatalog(session, 'suppliers', { ...input }, supplierId) as SupplierRecord;
  return request<SupplierRecord>(`/suppliers/${encodeURIComponent(supplierId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  }, session);
}

export async function fetchPurchases(session: AppSession, query: { supplierId?: string } = {}): Promise<PurchaseRecord[]> {
  await assertClientPermission(session, 'purchases.view');
  if (nativeOffline) return (await offlineView(session)).purchases.filter((purchase) => !query.supplierId || purchase.supplier.id === query.supplierId);
  const params = new URLSearchParams();
  if (query.supplierId) params.set('supplierId', query.supplierId);
  const suffix = params.size ? `?${params.toString()}` : '';
  return request<PurchaseRecord[]>(`/purchases${suffix}`, { method: 'GET' }, session);
}

export async function fetchBusinessUsers(session: AppSession): Promise<BusinessUserRecord[]> {
  await assertClientPermission(session, 'members.view');
  return request<BusinessUserRecord[]>(`/businesses/${encodeURIComponent(session.businessId)}/users`, { method: 'GET' }, session);
}

export async function addBusinessUser(
  session: AppSession,
  input: { email: string; role: 'ADMIN' | 'MEMBER' },
): Promise<AddedBusinessUserRecord> {
  await assertClientPermission(session, 'members.invite');
  return request<AddedBusinessUserRecord>(`/businesses/${encodeURIComponent(session.businessId)}/users`, {
    method: 'POST',
    body: JSON.stringify(input),
  }, session);
}

export async function updateBusinessUser(
  session: AppSession,
  userId: string,
  role: BusinessUserRecord['role'],
): Promise<{ id: string; role: BusinessUserRecord['role']; isActive: boolean }> {
  await assertClientPermission(session, 'members.update');
  return request<{ id: string; role: BusinessUserRecord['role']; isActive: boolean }>(`/businesses/${encodeURIComponent(session.businessId)}/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ role }),
  }, session);
}

export async function removeBusinessUser(session: AppSession, userId: string): Promise<void> {
  await assertClientPermission(session, 'members.remove');
  await request(`/businesses/${encodeURIComponent(session.businessId)}/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  }, session);
}

/** Shop details shown on receipts and invoices. */
export type BusinessDetails = {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  gstin?: string | null;
  stateCode?: string | null;
  invoicePrefix?: string;
  purchasePrefix?: string;
};

export type BusinessDetailsInput = Partial<Record<'name' | 'email' | 'phone' | 'address' | 'gstin' | 'stateCode' | 'invoicePrefix' | 'purchasePrefix', string>>;

/** Current shop details; offline devices fall back to the copy downloaded with the business. */
export async function fetchBusinessDetails(session: AppSession): Promise<BusinessDetails> {
  await assertClientPermission(session, 'business.view');
  const live = () => request<BusinessDetails>(`/businesses/${encodeURIComponent(session.businessId)}`, { method: 'GET' }, session);
  if (!nativeOffline) return live();
  try {
    return await live();
  } catch (error) {
    if (!isServerUnreachable(error)) throw error;
    return (await offlineView(session)).business as BusinessDetails;
  }
}

/** Shop details printed on receipts: the device copy on phones, so receipts open offline without waiting. */
export async function fetchReceiptShop(session: AppSession): Promise<BusinessDetails | null> {
  if (!nativeOffline) return fetchBusinessDetails(session);
  return (await offlineView(session)).business ?? null;
}

/** Saves shop details online and refreshes the device copy used by offline receipts. */
/**
 * Cancels a saved bill: the server reverses its stock and refunds what was
 * paid. It needs a connection; the device copy is refreshed afterwards.
 */
export async function cancelBill(session: AppSession, kind: 'sale' | 'purchase', id: string, input: { reason: string; refundMethod?: string }): Promise<SaleRecord | PurchaseRecord> {
  await assertClientPermission(session, kind === 'sale' ? 'sales.cancel' : 'purchases.cancel');
  if (nativeOffline) return offlineBillAction(session, kind, id, kind === 'sale' ? 'sales.cancel' : 'purchases.cancel', (view) => planCancel(view, kind, id, input));
  let record: SaleRecord | PurchaseRecord;
  try {
    record = await request<SaleRecord | PurchaseRecord>(`/${kind === 'sale' ? 'sales' : 'purchases'}/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: JSON.stringify(input) }, session);
  } catch (error) {
    if (isServerUnreachable(error)) throw new Error('Cancelling a bill needs a connection. Try again when you are online.');
    throw error;
  }
  if (nativeOffline) await refreshOfflineSnapshot(session).catch(() => undefined);
  return record;
}

/** Does a bill action on the phone (queued for the next sync) and returns the bill as the phone now shows it. */
async function offlineBillAction(session: AppSession, kind: 'sale' | 'purchase', id: string, permission: string, plan: (view: OfflineSnapshot) => PlannedAction): Promise<SaleRecord | PurchaseRecord> {
  try { await saveOfflineAction(session, permission, plan); }
  catch (error) { throw new ApiError(error instanceof Error ? error.message : 'Could not save this on your device.', 422); }
  const bill = await deviceBill(session, kind, id);
  if (!bill) throw new ApiError('Bill not found on this device.', 404);
  return bill;
}

/** A synced bill from the phone's copy, or null when it is not on the phone. */
async function deviceBill(session: AppSession, kind: 'sale' | 'purchase', id: string): Promise<SaleRecord | PurchaseRecord | null> {
  if (!nativeOffline) return null;
  const view = await offlineView(session).catch(() => null);
  return ((kind === 'sale' ? view?.sales : view?.purchases) as (SaleRecord | PurchaseRecord)[] | undefined)?.find((bill) => bill.id === id) ?? null;
}

/**
 * The server's copy of a bill, to start a return from: the device copy may be
 * out of date (a return or payment recorded elsewhere since the last sync),
 * and the return form must show what the server will settle. Needs a connection.
 */
export async function fetchBillForReturn(session: AppSession, kind: 'sale' | 'purchase', id: string): Promise<SaleRecord | PurchaseRecord> {
  await assertClientPermission(session, kind === 'sale' ? 'sales.view' : 'purchases.view');
  if (id.startsWith('local_')) throw new Error('Wait for this bill to sync before returning items.');
  // Phones start from their own copy; the server re-checks quantities when the return is saved.
  const saved = await deviceBill(session, kind, id);
  if (saved) return saved;
  try {
    return await request<SaleRecord | PurchaseRecord>(`/${kind === 'sale' ? 'sales' : 'purchases'}/${encodeURIComponent(id)}`, { method: 'GET' }, session);
  } catch (error) {
    if (isServerUnreachable(error)) throw new Error('Returning items needs a connection. Try again when you are online.');
    throw error;
  }
}

/**
 * Records a return (credit note for a sale, debit note for a purchase): the
 * server moves the stock and settles the value. It needs a connection; the
 * device copy is refreshed afterwards. A retry with the same requestId is safe.
 */
export async function recordBillReturn(session: AppSession, kind: 'sale' | 'purchase', id: string, input: { requestId: string; items: { itemId: string; quantity: string; pieceCount?: number }[]; reason?: string; refundMethod?: string }): Promise<SaleRecord | PurchaseRecord> {
  await assertClientPermission(session, kind === 'sale' ? 'sales.return' : 'purchases.return');
  if (nativeOffline) return offlineBillAction(session, kind, id, kind === 'sale' ? 'sales.return' : 'purchases.return', (view) => planBillReturn(view, kind, id, input));
  if (id.startsWith('local_')) throw new Error('Wait for this bill to sync before returning items.');
  let record: SaleRecord | PurchaseRecord;
  try {
    record = await request<SaleRecord | PurchaseRecord>(`/${kind === 'sale' ? 'sales' : 'purchases'}/${encodeURIComponent(id)}/returns`, { method: 'POST', body: JSON.stringify(input) }, session);
  } catch (error) {
    if (isServerUnreachable(error)) throw new Error('Returning items needs a connection. Try again when you are online.');
    throw error;
  }
  if (nativeOffline) await refreshOfflineSnapshot(session).catch(() => undefined);
  return record;
}

/**
 * The server's copy of a bill, to edit its items from: the form must start
 * from the bill's current lines and revision. Needs a connection.
 */
export async function fetchBillForEdit(session: AppSession, kind: 'sale' | 'purchase', id: string): Promise<SaleRecord | PurchaseRecord> {
  await assertClientPermission(session, kind === 'sale' ? 'sales.edit' : 'purchases.edit');
  if (id.startsWith('local_')) throw new Error('Wait for this bill to sync before editing its items.');
  // Phones start from their own copy; the server refuses the edit if the bill's revision moved on.
  const saved = await deviceBill(session, kind, id);
  if (saved) return saved;
  try {
    return await request<SaleRecord | PurchaseRecord>(`/${kind === 'sale' ? 'sales' : 'purchases'}/${encodeURIComponent(id)}`, { method: 'GET' }, session);
  } catch (error) {
    if (isServerUnreachable(error)) throw new Error('Editing a bill needs a connection. Try again when you are online.');
    throw error;
  }
}

/**
 * Saves new items for a completed bill: the server moves stock by the
 * difference, refunds money paid above the new total and raises the revision.
 * It needs a connection; the device copy is refreshed afterwards. A retry with
 * the same requestId is safe.
 */
export async function editBillItems(session: AppSession, kind: 'sale' | 'purchase', id: string, input: SaleEditInput | PurchaseEditInput): Promise<SaleRecord | PurchaseRecord> {
  await assertClientPermission(session, kind === 'sale' ? 'sales.edit' : 'purchases.edit');
  if (nativeOffline) return offlineBillAction(session, kind, id, kind === 'sale' ? 'sales.edit' : 'purchases.edit', (view) => planBillEdit(view, kind, id, input));
  if (id.startsWith('local_')) throw new Error('Wait for this bill to sync before editing its items.');
  let record: SaleRecord | PurchaseRecord;
  try {
    record = await request<SaleRecord | PurchaseRecord>(`/${kind === 'sale' ? 'sales' : 'purchases'}/${encodeURIComponent(id)}/items`, { method: 'PUT', body: JSON.stringify(input) }, session);
  } catch (error) {
    if (isServerUnreachable(error)) throw new Error('Editing a bill needs a connection. Try again when you are online.');
    throw error;
  }
  if (nativeOffline) await refreshOfflineSnapshot(session).catch(() => undefined);
  return record;
}

/**
 * Saves a stock adjustment. It needs a connection: a count's difference is
 * worked out from the server's stock (not the device copy), and the server
 * refuses it if stock moves before it is saved. Changes still waiting to sync
 * on this phone go first, so a counted sale is not taken off twice.
 */
export async function adjustStock(session: AppSession, input: Omit<StockAdjustmentInput, 'currentStock' | 'currentPieces'> & { isSection?: boolean }) {
  await assertClientPermission(session, 'inventory.adjust');
  const { isSection, ...typed } = input;
  // One id per adjustment: the server applies a repeat of it (a retry after a lost response) only once.
  const requestId = randomUUID();
  if (nativeOffline) {
    // Worked out from the phone's stock and sent with the next sync; a count the server finds out of date is refused there.
    let planned: ReturnType<typeof planAdjustment> | undefined;
    try { await saveOfflineAction(session, 'inventory.adjust', (view) => { planned = planAdjustment(view, typed, requestId); return planned.action; }); }
    catch (error) { throw new ApiError(error instanceof Error ? error.message : 'Could not adjust the stock on this device.', 422); }
    const { plan } = planned!;
    const movement = { id: `local_${Date.now()}`, productId: input.productId, type: plan.request.type, quantity: Math.abs(plan.change), balanceAfter: plan.after, ...(plan.pieces ? { pieceCount: plan.pieces.change, pieceBalanceAfter: plan.pieces.after } : {}), note: plan.request.note ?? null, createdAt: new Date().toISOString() } as unknown as InventoryTransactionRecord;
    return { plan, movement };
  }
  try {
    const stock = await request<InventoryRecord>(`/products/${encodeURIComponent(input.productId)}/stock`, { method: 'GET' }, session);
    if (stock.createdAt === null) throw new Error('Record the opening stock for this product first, on its product page.');
    const plan = planStockAdjustment({ ...typed, currentStock: stock.quantity, ...(isSection ? { currentPieces: stock.pieceCount ?? null } : {}) });
    if (!plan.ok) throw new Error(plan.error);
    const movement = await request<InventoryTransactionRecord>('/inventory/adjustments', { method: 'POST', body: JSON.stringify({ ...plan.request, requestId }) }, session);
    return { plan, movement };
  } catch (error) {
    if (isServerUnreachable(error)) throw new Error('Adjusting stock needs a connection. Try again when you are online.');
    throw error;
  }
}

export async function updateBusinessDetails(session: AppSession, input: BusinessDetailsInput): Promise<BusinessDetails> {
  await assertClientPermission(session, 'business.update');
  let updated: BusinessDetails;
  if (nativeOffline) {
    try { updated = (await saveOfflineAction(session, 'business.update', (view) => planBusinessDetails(view, input))).business!; }
    catch (error) { throw new ApiError(error instanceof Error ? error.message : 'Could not save the shop details on this device.', 422); }
  } else updated = await request<BusinessDetails>(`/businesses/${encodeURIComponent(session.businessId)}`, { method: 'PATCH', body: JSON.stringify(input) }, session);
  if (appSession.current?.businessId === session.businessId && appSession.current.businessName !== updated.name) {
    appSession.current = { ...appSession.current, businessName: updated.name };
    await persistSession(appSession.current).catch(() => undefined);
  }
  return updated;
}

export async function fetchPricingAccess(session: AppSession): Promise<PricingAccess> {
  // Phones keep the setting and the person's permissions with the business.
  if (nativeOffline) return { ...(await offlineView(session)).access };
  return request<PricingAccess>(`/businesses/${encodeURIComponent(session.businessId)}/pricing-access`, { method: 'GET' }, session);
}

export async function updatePricingAccess(session: AppSession, membersCanViewPurchasePrice: boolean): Promise<Pick<PricingAccess, 'membersCanViewPurchasePrice'>> {
  await assertClientPermission(session, 'pricing.manage');
  if (nativeOffline) {
    try { await saveOfflineAction(session, 'pricing.manage', (view) => planPricingAccess(view, membersCanViewPurchasePrice)); }
    catch (error) { throw new ApiError(error instanceof Error ? error.message : 'Could not save this setting on this device.', 422); }
    return { membersCanViewPurchasePrice };
  }
  return request<Pick<PricingAccess, 'membersCanViewPurchasePrice'>>(
    `/businesses/${encodeURIComponent(session.businessId)}/pricing-access`,
    { method: 'PATCH', body: JSON.stringify({ membersCanViewPurchasePrice }) },
    session,
  );
}

export async function createPurchase(session: AppSession, input: CreatePurchaseInput): Promise<PurchaseRecord> {
  await assertClientPermission(session, 'purchases.create');
  if (nativeOffline) { try { return await saveOfflineTransaction(session, 'purchase', input) as PurchaseRecord; } catch (error) { throw new ApiError(error instanceof Error ? error.message : 'Could not save this purchase on your device.', 422); } }
  const saved = await request<PurchaseRecord>('/purchases', {
    method: 'POST',
    body: JSON.stringify(input),
  }, session);
  if (nativeOffline) { await rememberConfirmedTransaction(session, 'purchase', saved).catch(() => undefined); await refreshOfflineSnapshot(session); }
  return saved;
}

export async function fetchPurchase(session: AppSession, purchaseId: string): Promise<PurchaseRecord> {
  await assertClientPermission(session, 'purchases.view');
  if (nativeOffline) { const purchase = (await offlineView(session)).purchases.find((record) => record.id === purchaseId || (purchaseId.startsWith('local_') && record.requestId === purchaseId.slice(6))); if (purchase) return purchase; }
  return request<PurchaseRecord>(`/purchases/${encodeURIComponent(purchaseId)}`, { method: 'GET' }, session);
}

export async function recordTransactionPayment(session: AppSession, kind: 'sale' | 'purchase', id: string, input: { amount: string; method: string; requestId: string; openingAmountPaid?: string; paidAt?: string }): Promise<SaleRecord | PurchaseRecord> {
  await assertClientPermission(session, kind === 'sale' ? 'sales.payments' : 'purchases.payments');
  // Phones record it on their copy, also for a bill not synced yet; it goes up after the bill.
  if (nativeOffline) return offlineBillAction(session, kind, id, kind === 'sale' ? 'sales.payments' : 'purchases.payments', (view) => planPayment(view, kind, id, input));
  if (id.startsWith('local_')) throw new Error('Synchronize this transaction before recording another payment.');
  const saved = await request<SaleRecord | PurchaseRecord>(`/${kind}s/${encodeURIComponent(id)}/payments`, { method: 'POST', body: JSON.stringify(input) }, session);
  if (nativeOffline) { await rememberConfirmedTransaction(session, kind, saved).catch(() => undefined); await refreshOfflineSnapshot(session); }
  return saved;
}

configureOffline(async <T>(path: string, options: RequestInit, session: AppSession) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try { return await request<T>(path, { ...options, signal: controller.signal }, session); }
  finally { clearTimeout(timeout); }
}, () => appSession.current, localizeLegacyUploads);

// Before each sync, a quick GET /health tells a server that is down apart from a slow one.
configureServerCheck(async () => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SERVER_CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE_URL}/health`, { signal: controller.signal, headers: { Accept: 'application/json' } });
    return serverIsUp(response.ok, await response.json().catch(() => null));
  } catch { return false; }
  finally { clearTimeout(timeout); }
});

configureFileStorage(request, () => appSession.current, API_BASE_URL, async () => { const session = appSession.current; if (session) await renewSession(session); });

// Access management always uses the shared server identity and selected business.
export async function fetchEffectiveAccess(session: AppSession): Promise<EffectiveAccess> {
  const access = await grantedAccess(session);
  // A phone shows purchase costs only once they are switched on for it: see cost-visibility-core.ts.
  return { ...access, permissions: permissionsOnDevice(access.permissions, await costsShownOnDevice()) };
}
/** What the person's role allows, before this phone's own purchase-price switch. */
export async function grantedAccess(session: AppSession): Promise<EffectiveAccess> {
  // A device-only shop has one person, its owner, with every permission.
  if (isDeviceOnly(session)) return { userId: session.user.id, businessId: session.businessId, role: 'OWNER', permissions: [...DEFAULT_ROLE_PERMISSIONS.OWNER], platformAccess: false };
  const live = () => request<EffectiveAccess>(`/businesses/${encodeURIComponent(session.businessId)}/access/me`, {}, session);
  // Native devices use the permissions saved with the business (refreshed by every
  // sync), so screens do not wait on the server; the server still checks every change.
  return nativeOffline ? savedOrLiveAccess(() => cachedAccess(session), live) : live();
}
export async function accessRequest<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const session = appSession.current;
  if (isDeviceOnly(session)) throw new Error(GUEST_ACCOUNT_MESSAGE);
  if (!session?.businessId) throw new Error('Select a business in server mode to manage access.');
  return request<T>(`/businesses/${encodeURIComponent(session.businessId)}/access/${path}`, options, session);
}
export const GUEST_ACCOUNT_MESSAGE = 'Create an account to add staff and choose what they can do.';
async function assertClientPermission(session: AppSession, permission: Permission) {
  const access = await fetchEffectiveAccess(session);
  if (!access.permissions.includes(permission)) throw new ApiError(permissionDeniedMessage(permission), 403);
}
/** Account email requests (verify the email, reset a forgotten password): used by services/account-email.ts. */
export function accountEmailRequest<T>(path: string, method: 'GET' | 'POST', body?: unknown, session?: AppSession | null): Promise<T> {
  return request<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, session);
}

/** Full shop backups (owners only): JSON calls under /backup, signed in and renewed like any other request. */
export async function backupRequest<T = unknown>(path: string, options: RequestInit, session: AppSession): Promise<T> {
  if (isDeviceOnly(session)) throw new Error(GUEST_BACKUP_MESSAGE);
  return request<T>(`/backup${path}`, options, session);
}
export const GUEST_BACKUP_MESSAGE = 'This shop is kept only on this phone. Create an account and move the shop online first, then you can download a full backup.';
