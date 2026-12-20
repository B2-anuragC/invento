// Hands the reviewed lines of a scanned bill to the quick sale, which opens
// after the scan screen and picks them up once its own data has loaded.
import type { LearnedAlias } from '@invento/shared';
import type { QuickLine } from './bill-scan';

export type ScannedBill = {
  lines: QuickLine[];
  /** The uploaded bill photo, attached to the sale as its reference image. */
  referenceImage: string;
  /** The customer name written on the bill, if any, to preselect a matching customer. */
  customerName: string | null;
  /** Names confirmed in review, remembered once the sale is recorded. */
  learnedAliases?: LearnedAlias[];
  /** The business it was scanned in; another business never receives it. */
  businessId: string;
};

let pending: ScannedBill | null = null;

export function sendScannedBill(bill: ScannedBill): void {
  pending = bill;
}

/** Returns and clears the scanned bill for this business, if there is one. */
export function receiveScannedBill(businessId: string | null | undefined): ScannedBill | null {
  if (!pending || !businessId || pending.businessId !== businessId) return null;
  const bill = pending;
  pending = null;
  return bill;
}
