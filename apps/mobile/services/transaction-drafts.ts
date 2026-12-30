import { localizeLegacyUploads } from './file-storage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LearnedAlias } from '@invento/shared';
import type { AppSession, FileAttachment } from './api';
export type TransactionDraft = {
  source?: 'quick';
  referenceImage?: string;
  /** Names confirmed on the scanned bill this sale came from. */
  learnedAliases?: LearnedAlias[];
  attachment?: FileAttachment;
  /** The bill's GST switch; drafts saved before it had none and start with GST off. */
  chargeGst?: boolean;
  /** The bill discount; drafts saved before it had none and start without a discount. */
  discountMode?: 'amount' | 'percent';
  discountValue?: string;
  /** Pieces typed for aluminium sections, by line. */
  pieces?: Record<string, string>;
  /** A backdated bill day (YYYY-MM-DD). Missing means today. */
  billDay?: string;
  /**
   * True when `prices` holds only the prices the person typed. Older drafts kept
   * a copy of every product's price, which goes stale when prices change.
   */
  editedPricesOnly?: boolean;
  version: 1; kind: 'sale' | 'purchase'; requestId: string; updatedAt: string; contactId: string; contactName: string; quantities: Record<string, string>; prices: Record<string, string>; sellingUnits?: Record<string, string>; selectedOptions?: Record<string, string>; invoiceNumber?: string; paymentMode: 'full' | 'partial' | 'credit'; paidInput: string; dueDate: string; paymentMethod: string; step: 1 | 2 | 3; outcome: 'rejected' | 'unknown' | null;
};
const key = (session: AppSession, kind: TransactionDraft['kind'], slot = 'standard') => `invento.draft.v1.${session.user.id}.${session.businessId}.${kind}${slot === 'standard' ? '' : `.${slot}`}`;
let writes = Promise.resolve();
export function saveDraft(session: AppSession, draft: TransactionDraft, slot = 'standard') {
  const result = writes.catch(() => {}).then(() => AsyncStorage.setItem(key(session, draft.kind, slot), JSON.stringify(draft)));
  writes = result;
  return result;
}
export function clearDraft(session: AppSession, kind: TransactionDraft['kind'], slot = 'standard') {
  const result = writes.catch(() => {}).then(() => AsyncStorage.removeItem(key(session, kind, slot)));
  writes = result;
  return result;
}
export async function readDraft(session: AppSession, kind: TransactionDraft['kind'], slot = 'standard'): Promise<TransactionDraft | null> {
  await writes.catch(() => {});
  const raw = await AsyncStorage.getItem(key(session, kind, slot));
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    const stringRecord = (entry: unknown) => entry !== null && typeof entry === 'object' && !Array.isArray(entry) && Object.values(entry).every((item) => typeof item === 'string');
    if (value.version !== 1 || value.kind !== kind || typeof value.requestId !== 'string' || !stringRecord(value.quantities) || !stringRecord(value.prices) || ![1, 2, 3].includes(value.step)) return null;
    if (!['full', 'partial', 'credit'].includes(value.paymentMode) || !['updatedAt', 'contactId', 'contactName', 'paidInput', 'dueDate', 'paymentMethod'].every((field) => typeof value[field] === 'string')) return null;
    if (![null, 'rejected', 'unknown'].includes(value.outcome) || (value.sellingUnits !== undefined && !stringRecord(value.sellingUnits)) || (value.selectedOptions !== undefined && !stringRecord(value.selectedOptions))) return null;
    if (value.chargeGst !== undefined && typeof value.chargeGst !== 'boolean') return null;
    // Newer optional fields: a damaged value is dropped, never the draft.
    if (value.discountMode !== undefined && !['amount', 'percent'].includes(value.discountMode)) { delete value.discountMode; delete value.discountValue; }
    if (value.discountValue !== undefined && typeof value.discountValue !== 'string') { delete value.discountMode; delete value.discountValue; }
    if (value.pieces !== undefined && !stringRecord(value.pieces)) delete value.pieces;
    if (value.billDay !== undefined && !(typeof value.billDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.billDay))) delete value.billDay;
    if (value.editedPricesOnly !== undefined && typeof value.editedPricesOnly !== 'boolean') delete value.editedPricesOnly;
    if (value.referenceImage !== undefined && (typeof value.referenceImage !== 'string' || value.referenceImage.length > 2800000 || !(/^(?:data:image\/jpeg;base64,|\/files\/[a-f0-9]{64}\/original$|file:\/\/)/.test(value.referenceImage)))) return null;
    if (value.attachment !== undefined && (value.attachment === null || typeof value.attachment !== 'object' || !['name', 'mimeType'].every((field) => typeof value.attachment[field] === 'string') || (typeof value.attachment.url !== 'string' && typeof value.attachment.base64 !== 'string') || (value.attachment.base64?.length ?? 0) > 13981016)) return null;
    // Learned names are a bonus: a damaged list is dropped, never the draft.
    if (value.learnedAliases !== undefined && !(Array.isArray(value.learnedAliases) && value.learnedAliases.every((entry: Record<string, unknown>) => entry && typeof entry.written === 'string' && typeof entry.productId === 'string' && (entry.sellingOptionId === undefined || entry.sellingOptionId === null || typeof entry.sellingOptionId === 'string')))) delete value.learnedAliases;
    if (raw.includes('base64')) { const migrated = await localizeLegacyUploads(value, session) as TransactionDraft; await saveDraft(session, migrated, slot); return migrated; }
    return value;
  } catch { return null; }
}
