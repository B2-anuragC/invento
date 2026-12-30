// Actions a phone does on its own copy of the business and sends with the next
// scheduled sync: payments, cancelling, returns and item edits of bills, stock
// adjustments, shop details and the pricing setting. Each one is checked here
// with the server's rules and turned into
//   - the bill as it looks after the action (shown at once on the phone),
//   - the stock it moves, and
//   - the exact request the server already accepts, replayed during the sync.
// The server stays the authority: it checks every request again when it
// arrives, and a refusal shows on the Sync screen.
import {
  editedPieces,
  isAluminiumSection,
  NOT_A_SECTION_MESSAGE,
  returnPieces,
  returnPiecesError,
  billEditBlockReason,
  billEditSettlement,
  planStockAdjustment,
  returnLineAmounts,
  returnQuantityError,
  returnSettlement,
  sellingUnitConversion,
  sumAmounts,
  WALK_IN_EDIT_MESSAGE,
  NOTHING_RETURNED,
  type StockAdjustmentInput,
  type StockAdjustmentPlan,
} from '@invento/shared';
import { billPieces, movePieces } from './aluminium';
import type { BusinessDetails, BusinessDetailsInput, CreatePurchaseInput, CreateSaleInput, PaymentRecord, ProductRecord, PurchaseRecord, ReturnNoteRecord, SaleRecord } from './api';
import type { PurchaseEditInput, SaleEditInput } from './bill-edit';
import { quantityText, returnedByLine } from './bill-returns';
import type { OfflineSnapshot } from './offline-model';
import { buildOfflineTransaction, type TransactionRecord } from './offline-transactions';

export type BillKind = 'sale' | 'purchase';
export type ActionKind = 'payment' | 'cancel' | 'return' | 'edit' | 'adjust' | 'business' | 'pricing';
/** A request to replay during the sync. `{bill}` in the path stands for the bill's server id. */
export type ActionRequest = { method: 'POST' | 'PUT' | 'PATCH'; path: string; body: Record<string, unknown> };
/** The bill an action is for; a bill made on this phone is found by its requestId once it has synced. */
export type ActionBillRef = { kind: BillKind; id: string; requestId?: string | null };
/** A stock change in the product's own unit (negative takes stock away), with how the stock history shows it. */
export type ActionMovement = { productId: string; quantity: number; /** Aluminium sections: pieces, signed on their own. */ pieces?: number; type: string; note: string };
export type PlannedAction = {
  kind: ActionKind;
  request: ActionRequest;
  bill?: ActionBillRef;
  /** The bill after the action. */
  record?: TransactionRecord;
  movements?: ActionMovement[];
  business?: BusinessDetails;
  membersCanViewPurchasePrice?: boolean;
};

const METHODS = ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'OTHER'];
const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);
const money = (value: number) => (value / 100).toFixed(2);
const amountText = (value: unknown) => Number(value ?? 0).toFixed(2);
const indiaDay = (value: string | number | Date) => new Date(new Date(value).getTime() + 19_800_000).toISOString().slice(0, 10);
const billDate = (kind: BillKind, bill: TransactionRecord) => (kind === 'sale' ? (bill as SaleRecord).saleDate : (bill as PurchaseRecord).purchaseDate);
const billPath = (kind: BillKind, rest: string) => `/${kind === 'sale' ? 'sales' : 'purchases'}/{bill}/${rest}`;
const isUnsynced = (bill: TransactionRecord) => bill.id.startsWith('local_') || !!bill.syncState;

/** The bill on this phone, or why it cannot be used. */
export function deviceBill(view: OfflineSnapshot, kind: BillKind, id: string): TransactionRecord {
  const bill = (kind === 'sale' ? view.sales : view.purchases).find((entry) => entry.id === id) as TransactionRecord | undefined;
  if (!bill) throw new Error(kind === 'sale' ? 'Sale not found on this device.' : 'Purchase not found on this device.');
  return bill;
}
const reference = (kind: BillKind, bill: TransactionRecord): ActionBillRef => ({ kind, id: bill.id, requestId: bill.requestId ?? null });
const product = (view: OfflineSnapshot, id: string) => view.products.find((entry) => entry.id === id) as ProductRecord | undefined;
const stockOf = (view: OfflineSnapshot, productId: string) => Number(view.inventory.find((entry) => entry.productId === productId)?.quantity ?? 0);
const piecesOf = (view: OfflineSnapshot, productId: string) => view.inventory.find((entry) => entry.productId === productId)?.pieceCount ?? 0;
const productName = (view: OfflineSnapshot, line: { productId: string; product?: { name: string } }) => line.product?.name ?? product(view, line.productId)?.name ?? 'Item';

type SaleLine = SaleRecord['items'][number] & { stockQuantity?: string | number | null };
/**
 * The stock one bill line holds, in the product's own unit: what the server
 * recorded (pieces for grouped products) when the line carries it, otherwise
 * worked out from how it was sold, as a new sale would.
 */
export function lineStock(view: OfflineSnapshot, kind: BillKind, line: SaleLine | PurchaseRecord['items'][number]): number {
  const item = product(view, line.productId);
  const perUnit = item?.piecesPerUnit ?? 1;
  if (kind === 'purchase') return Number(line.quantity);
  const sale = line as SaleLine;
  if (sale.stockQuantity != null) return Number(sale.stockQuantity) / perUnit;
  if (!item) return Number(sale.quantity);
  const option = item.sellingOptions?.find((entry) => entry.id === sale.sellingOptionId);
  const unit = option?.unit ?? sale.unit ?? item.unit;
  const conversion = sellingUnitConversion(item.unit, item.piecesPerUnit, unit, option?.piecesPerUnit);
  if (!conversion) return Number(sale.quantity);
  const perOption = option ? (conversion.perOption ? 1 : Number(option.quantity ?? 1)) : Number(sale.unitsPerOption ?? 1);
  const moved = (Number(sale.quantity) * perOption * conversion.numerator) / conversion.denominator;
  return moved / (conversion.unit === 'PIECE' ? perUnit : 1);
}

/** The stock a bill holds per product, signed as it moved stock (a sale took it: negative). */
function heldStock(view: OfflineSnapshot, kind: BillKind, bill: TransactionRecord): Map<string, number> {
  const held = new Map<string, number>();
  for (const line of bill.items as (SaleLine | PurchaseRecord['items'][number])[]) {
    const moved = lineStock(view, kind, line) * (kind === 'sale' ? -1 : 1);
    held.set(line.productId, (held.get(line.productId) ?? 0) + moved);
  }
  return held;
}
const round3 = (value: number) => Math.round(value * 1000) / 1000;

export type PaymentInput = { amount: string; method: string; requestId: string; openingAmountPaid?: string; paidAt?: string };
/** A payment received for a sale or paid for a purchase (the server's recordTransactionPayment rules). */
export function planPayment(view: OfflineSnapshot, kind: BillKind, id: string, input: PaymentInput, now = new Date()): PlannedAction {
  const bill = deviceBill(view, kind, id);
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(input.amount) || cents(input.amount) <= 0) throw new Error('Payment must be greater than zero.');
  if (!METHODS.includes(input.method)) throw new Error('Invalid payment method.');
  if (input.paidAt !== undefined) {
    if (!Number.isFinite(Date.parse(input.paidAt))) throw new Error('Enter a valid payment date.');
    if (indiaDay(input.paidAt) > indiaDay(now)) throw new Error('A payment cannot be dated in the future.');
    if (indiaDay(input.paidAt) < indiaDay(billDate(kind, bill))) throw new Error('The payment date cannot be before the bill date.');
  }
  if (bill.status && bill.status !== 'COMPLETED') throw new Error('Payments require a completed transaction.');
  if ((bill.payments ?? []).some((payment) => payment.id === `local_${input.requestId}`)) return { kind: 'payment', request: { method: 'POST', path: billPath(kind, 'payments'), body: { ...input } }, bill: reference(kind, bill), record: bill };
  const net = cents(bill.total) - cents(bill.returnedTotal);
  let already: number;
  if (bill.amountPaid == null) {
    if (input.openingAmountPaid === undefined) throw new Error('Confirm the previously paid amount for this historical transaction first.');
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(input.openingAmountPaid) || cents(input.openingAmountPaid) > net) throw new Error('Payment cannot exceed the transaction total.');
    already = cents(input.openingAmountPaid);
  } else already = cents(bill.amountPaid);
  const amount = cents(input.amount);
  if (already + amount > net) throw new Error('Payment exceeds the remaining balance.');
  const paidAt = input.paidAt ?? now.toISOString();
  const added: PaymentRecord[] = [
    ...(bill.amountPaid == null && already > 0 ? [{ id: `local_${input.requestId}_opening`, amount: money(already), method: input.method, kind: 'OPENING_BALANCE', paidAt }] : []),
    { id: `local_${input.requestId}`, amount: money(amount), method: input.method, kind: 'PAYMENT', paidAt },
  ];
  const record = { ...bill, amountPaid: money(already + amount), payments: [...(bill.payments ?? []), ...added] } as TransactionRecord;
  return { kind: 'payment', request: { method: 'POST', path: billPath(kind, 'payments'), body: { ...input } }, bill: reference(kind, bill), record };
}

/** The method a refund goes back by: the one chosen, else the bill's last payment's, else cash. */
const refundBy = (bill: TransactionRecord, chosen?: string | null) => chosen ?? [...(bill.payments ?? [])].reverse().find((payment) => payment.kind === 'PAYMENT')?.method ?? 'CASH';

export type CancelInput = { reason: string; refundMethod?: string; cancelledAt?: string };
/** Cancels a completed bill: its stock goes back, money paid is refunded, the number stays (the server's cancelTransaction rules). */
export function planCancel(view: OfflineSnapshot, kind: BillKind, id: string, input: CancelInput, now = new Date()): PlannedAction {
  const bill = deviceBill(view, kind, id);
  const reason = input.reason.trim();
  if (!reason) throw new Error('Enter why this bill is cancelled.');
  const request: ActionRequest = { method: 'POST', path: billPath(kind, 'cancel'), body: { ...input, reason, cancelledAt: input.cancelledAt ?? now.toISOString() } };
  if (bill.status === 'CANCELLED') return { kind: 'cancel', request, bill: reference(kind, bill), record: bill };
  if (bill.status && bill.status !== 'COMPLETED') throw new Error('Only a completed bill can be cancelled.');
  if ((bill.returns?.length ?? 0) > 0 || cents(bill.returnedTotal) > 0) throw new Error('This bill has returns, so it cannot be cancelled. Return the remaining items instead.');
  const movements: ActionMovement[] = [];
  const pieces = billPieces(bill.items);
  for (const [productId, moved] of heldStock(view, kind, bill)) {
    const back = round3(-moved);
    const piecesBack = (pieces.get(productId) ?? 0) * (kind === 'sale' ? 1 : -1);
    if (back === 0 && !piecesBack) continue;
    if ((back < 0 && stockOf(view, productId) + back < -1e-9) || (piecesBack < 0 && piecesOf(view, productId) + piecesBack < 0)) throw new Error('Stock from this purchase has already been sold or used, so the purchase cannot be cancelled.');
    movements.push({ productId, quantity: back, ...(piecesBack ? { pieces: piecesBack } : {}), type: kind === 'sale' ? 'RETURN_IN' : 'RETURN_OUT', note: `Cancelled ${kind} · pending sync` });
  }
  const paid = cents(bill.amountPaid);
  const record = {
    ...bill,
    status: 'CANCELLED',
    cancelledAt: request.body.cancelledAt as string,
    cancelReason: reason,
    ...(paid > 0 ? { amountPaid: '0.00', payments: [...(bill.payments ?? []), { id: `local_refund_${bill.id}`, amount: money(paid), method: refundBy(bill, input.refundMethod), kind: 'REFUND', paidAt: request.body.cancelledAt as string }] } : {}),
  } as TransactionRecord;
  return { kind: 'cancel', request, bill: reference(kind, bill), record, movements };
}

export type ReturnInput = { requestId: string; items: { itemId: string; quantity: string; pieceCount?: number }[]; reason?: string; refundMethod?: string; returnDate?: string };
/**
 * A sales return (credit note) or purchase return (debit note): each line is
 * checked against what is left, its amounts are reversed in proportion, the
 * value first reduces what is owed and the rest is refunded (the server's
 * recordReturn rules). The note is numbered by the server when it syncs.
 */
export function planBillReturn(view: OfflineSnapshot, kind: BillKind, id: string, input: ReturnInput, now = new Date()): PlannedAction {
  const bill = deviceBill(view, kind, id);
  const request: ActionRequest = { method: 'POST', path: billPath(kind, 'returns'), body: { ...input, returnDate: input.returnDate ?? now.toISOString() } };
  if (bill.returns?.some((note) => note.id === `local_${input.requestId}`)) return { kind: 'return', request, bill: reference(kind, bill), record: bill };
  if (isUnsynced(bill)) throw new Error('Wait for this bill to sync before returning items.');
  if (bill.status === 'CANCELLED') throw new Error('A cancelled bill cannot be returned.');
  if (bill.status && bill.status !== 'COMPLETED') throw new Error('Only a completed bill can be returned.');
  if (!input.items.length) throw new Error('Choose at least one item to return.');
  const lines = bill.items as (SaleLine | PurchaseRecord['items'][number])[];
  const returned = returnedByLine({ kind, returns: bill.returns as never, items: lines.map((line) => ({ id: line.id, name: productName(view, line), quantity: line.quantity, returnedQuantity: line.returnedQuantity })) });
  const seen = new Set<string>();
  const movements: ActionMovement[] = [];
  const noteItems: ReturnNoteRecord['items'] = [];
  const planned = input.items.map(({ itemId, quantity, pieceCount }) => {
    const line = lines.find((entry) => entry.id === itemId);
    if (!line) throw new Error('A returned item is not on this bill.');
    if (seen.has(itemId)) throw new Error('Each item can appear only once in a return.');
    seen.add(itemId);
    const sold = quantityText(line.quantity);
    const before = returned.get(itemId) ?? NOTHING_RETURNED;
    const invalid = returnQuantityError(sold, before.quantity, quantity);
    if (invalid) throw new Error(`${productName(view, line)}: ${invalid}`);
    const amounts = returnLineAmounts({ quantity: sold, lineTotal: amountText(line.lineTotal), discountAmount: amountText((line as SaleLine).discountAmount), taxAmount: amountText(line.taxAmount) }, before, quantity);
    const stock = round3((lineStock(view, kind, line) * Number(quantity)) / Number(sold));
    if (stock <= 0) throw new Error(`${productName(view, line)}: this quantity is too small to return.`);
    const isSection = isAluminiumSection(product(view, line.productId));
    if (pieceCount !== undefined && !isSection) throw new Error(NOT_A_SECTION_MESSAGE);
    const returnedPieces = line.returnedPieceCount ?? 0;
    const whole = Math.abs(Number(before.quantity) + Number(quantity) - Number(sold)) < 1e-9;
    const pieces = isSection ? returnPieces({ pieceCount: line.pieceCount, returnedPieces }, pieceCount, whole) : null;
    const piecesProblem = pieces === null ? '' : returnPiecesError(line.pieceCount, returnedPieces, pieces);
    if (piecesProblem) throw new Error(`${productName(view, line)}: ${piecesProblem}`);
    if (kind === 'purchase' && (stockOf(view, line.productId) - stock < -1e-9 || (pieces && piecesOf(view, line.productId) - pieces < 0))) throw new Error(`Not enough ${productName(view, line)} in stock to return: it has already been sold or used.`);
    movements.push({ productId: line.productId, quantity: kind === 'sale' ? stock : -stock, ...(pieces === null ? {} : { pieces: kind === 'sale' ? pieces : 0 - pieces }), type: kind === 'sale' ? 'RETURN_IN' : 'RETURN_OUT', note: `${kind === 'sale' ? 'Credit note' : 'Debit note'} · pending sync` });
    noteItems.push({ id: `local_${input.requestId}_${itemId}`, ...(kind === 'sale' ? { saleItemId: itemId } : { purchaseItemId: itemId }), productId: line.productId, quantity, ...(pieces === null ? {} : { pieceCount: pieces }), lineTotal: amounts.lineTotal, discountAmount: amounts.discountAmount, gstRate: line.gstRate, taxAmount: amounts.taxAmount });
    return { itemId, quantity, pieces, amounts };
  });
  const subtotal = sumAmounts(planned.map((entry) => entry.amounts.lineTotal));
  const discountTotal = sumAmounts(planned.map((entry) => entry.amounts.discountAmount));
  const taxTotal = sumAmounts(planned.map((entry) => entry.amounts.taxAmount));
  const total = sumAmounts([subtotal, `-${discountTotal}`, taxTotal]);
  const settlement = returnSettlement({ netTotal: money(cents(bill.total) - cents(bill.returnedTotal)), amountPaid: bill.amountPaid == null ? null : amountText(bill.amountPaid), returnTotal: total });
  const refund = cents(settlement.refund);
  const refundMethod = refund > 0 ? refundBy(bill, input.refundMethod) : null;
  const returnDate = request.body.returnDate as string;
  const note: ReturnNoteRecord = { id: `local_${input.requestId}`, documentNumber: 'Pending sync', returnDate, subtotal, discountTotal, taxTotal, total, refundAmount: settlement.refund, refundMethod, reason: input.reason?.trim() || null, items: noteItems };
  const returnedTotal = cents(bill.returnedTotal) + cents(total);
  const record = {
    ...bill,
    returnedTotal: money(returnedTotal),
    netTotal: money(cents(bill.total) - returnedTotal),
    ...(bill.amountPaid != null && refund > 0 ? { amountPaid: money(cents(bill.amountPaid) - refund) } : {}),
    payments: refund > 0 ? [...(bill.payments ?? []), { id: `local_return_${input.requestId}`, amount: settlement.refund, method: refundMethod!, kind: 'REFUND', paidAt: returnDate }] : bill.payments,
    returns: [...(bill.returns ?? []), note],
    items: lines.map((line) => {
      const back = planned.find((entry) => entry.itemId === line.id);
      return back ? { ...line, returnedQuantity: quantityText(Number(line.returnedQuantity ?? 0) + Number(back.quantity)), ...(line.pieceCount == null ? {} : { returnedPieceCount: (line.returnedPieceCount ?? 0) + (back.pieces ?? 0) }) } : line;
    }),
  } as TransactionRecord;
  return { kind: 'return', request, bill: reference(kind, bill), record, movements };
}

/**
 * New items for a completed bill: the lines are priced exactly as a new bill's,
 * stock moves by the difference, money paid above the new total is refunded and
 * the revision goes up (the server's editItems/applyBillEdit rules).
 */
export function planBillEdit(view: OfflineSnapshot, kind: BillKind, id: string, input: SaleEditInput | PurchaseEditInput, now = new Date()): PlannedAction {
  const bill = deviceBill(view, kind, id);
  const request: ActionRequest = { method: 'PUT', path: billPath(kind, 'items'), body: { ...input, editedAt: input.editedAt ?? now.toISOString() } };
  if (isUnsynced(bill)) throw new Error('Wait for this bill to sync before editing its items.');
  if (!input.reason.trim()) throw new Error('Enter why this bill is edited.');
  const blocked = billEditBlockReason({ status: bill.status ?? 'COMPLETED', returnedTotal: amountText(bill.returnedTotal), returnCount: bill.returns?.length ?? 0 });
  if (blocked) throw new Error(blocked);
  if (input.revision !== undefined && bill.revision !== undefined && input.revision !== bill.revision) throw new Error('This bill was changed while you were editing it. Reload it and try again.');

  // Price the new lines as a new bill would, with the stock this bill already holds given back first.
  const held = heldStock(view, kind, bill);
  const heldPieces = billPieces(bill.items);
  const contactId = kind === 'sale' ? (bill as SaleRecord).customer.id : (bill as PurchaseRecord).supplier.id;
  const permission = kind === 'sale' ? 'sales.create' : 'purchases.create';
  const pricing: OfflineSnapshot = {
    ...view,
    access: { ...view.access, permissions: [...(view.access.permissions ?? []), permission] as never },
    inventory: view.inventory.map((entry) => ({ ...entry, quantity: Number(entry.quantity) - Math.min(0, held.get(entry.productId) ?? 0), ...(kind === 'sale' && heldPieces.has(entry.productId) ? { pieceCount: (entry.pieceCount ?? 0) + heldPieces.get(entry.productId)! } : {}) })),
    customers: view.customers.map((entry) => (entry.id === contactId ? ({ ...entry, status: 'ACTIVE', isWalkIn: false } as typeof entry) : entry)),
    suppliers: view.suppliers.map((entry) => (entry.id === contactId ? ({ ...entry, status: 'ACTIVE' } as typeof entry) : entry)),
  };
  const created = kind === 'sale'
    ? ({ requestId: input.requestId, customerId: contactId, saleDate: (bill as SaleRecord).saleDate, paymentMethod: (bill as SaleRecord).paymentMethod, chargeGst: input.chargeGst, discountAmount: (input as SaleEditInput).discountAmount, discountPercent: (input as SaleEditInput).discountPercent, items: (input as SaleEditInput).items } as CreateSaleInput)
    : ({ requestId: input.requestId, supplierId: contactId, purchaseDate: (bill as PurchaseRecord).purchaseDate, paymentMethod: 'CASH', invoiceNumber: (bill as PurchaseRecord).invoiceNumber ?? undefined, chargeGst: input.chargeGst, items: (input as PurchaseEditInput).items } as CreatePurchaseInput);
  const priced = buildOfflineTransaction(pricing, kind, created).record;
  if (input.expectedTotal !== undefined && cents(priced.total) !== cents(input.expectedTotal)) throw new Error('Prices changed while you were editing. Review the new total and save again.');
  if (kind === 'sale' && (bill as SaleRecord).customer.isWalkIn && (bill.amountPaid == null || cents(priced.total) > cents(bill.amountPaid))) throw new Error(WALK_IN_EDIT_MESSAGE);
  const settlement = billEditSettlement({ amountPaid: bill.amountPaid == null ? null : amountText(bill.amountPaid), total: amountText(priced.total) });
  if (input.expectedRefund !== undefined && cents(settlement.refund) !== cents(input.expectedRefund)) throw new Error('A payment was recorded on this bill while you were editing it. Reload it, check the refund and save again.');

  // Lines sent without pieces keep the pieces the bill recorded, as the server does.
  const lines = priced.items.map((item) => ({ productId: item.productId, pieceCount: item.pieceCount ?? null }));
  const nextPieces = editedPieces(lines, bill.items.map((item) => ({ productId: item.productId, pieceCount: item.pieceCount ?? null })));
  // Only the difference between what the bill holds and what its new lines need moves.
  const next = heldStock(view, kind, { ...bill, items: priced.items } as TransactionRecord);
  const movements: ActionMovement[] = [];
  for (const productId of [...new Set([...held.keys(), ...next.keys()])].sort()) {
    const delta = round3((next.get(productId) ?? 0) - (held.get(productId) ?? 0));
    const pieces = ((nextPieces.get(productId) ?? 0) - (heldPieces.get(productId) ?? 0)) * (kind === 'sale' ? -1 : 1);
    if (delta === 0 && !pieces) continue;
    if ((delta < 0 && stockOf(view, productId) + delta < -1e-9) || (pieces < 0 && piecesOf(view, productId) + pieces < 0)) {
      const name = product(view, productId)?.name ?? 'this item';
      throw new Error(kind === 'sale' ? `Not enough ${name} in stock for this change.` : `Not enough ${name} in stock to take off this purchase: it has already been sold or used.`);
    }
    const way = delta || pieces;
    movements.push({ productId, quantity: delta, ...(pieces ? { pieces } : {}), type: kind === 'sale' ? (way < 0 ? 'SALE' : 'RETURN_IN') : way > 0 ? 'PURCHASE' : 'RETURN_OUT', note: `Edited ${kind} · pending sync` });
  }
  const refund = cents(settlement.refund);
  const { id: _id, requestId: _requestId, syncState: _syncState, payments: _payments, amountPaid: _amountPaid, dueDate: _dueDate, paymentMethod: _method, ...details } = priced as TransactionRecord & { paymentMethod?: string };
  const record = {
    ...bill,
    ...details,
    // Line ids stay stable for the bill; they are replaced by the server's when it syncs.
    items: priced.items.map((item, index) => ({ ...item, ...(lines[index].pieceCount === null ? {} : { pieceCount: lines[index].pieceCount }), id: `${bill.id}_edit_${input.requestId}_${index}` })),
    revision: (bill.revision ?? 1) + 1,
    editedAt: request.body.editedAt as string,
    editReason: input.reason.trim(),
    amountPaid: settlement.amountPaid,
    payments: refund > 0 ? [...(bill.payments ?? []), { id: `local_edit_${input.requestId}`, amount: settlement.refund, method: refundBy(bill, input.refundMethod), kind: 'REFUND', paidAt: request.body.editedAt as string }] : bill.payments,
  } as TransactionRecord;
  return { kind: 'edit', request, bill: reference(kind, bill), record, movements };
}

/** A stock count or adjustment, worked out from this phone's stock (the shared planStockAdjustment rules). */
export function planAdjustment(view: OfflineSnapshot, input: Omit<StockAdjustmentInput, 'currentStock' | 'currentPieces'>, requestId?: string): { action: PlannedAction; plan: Extract<StockAdjustmentPlan, { ok: true }> } {
  const stock = view.inventory.find((entry) => entry.productId === input.productId);
  if (!stock) throw new Error('Record the opening stock for this product first, on its product page.');
  const plan = planStockAdjustment({ ...input, currentStock: stock.quantity, ...(isAluminiumSection(product(view, input.productId)) ? { currentPieces: stock.pieceCount ?? null } : {}) });
  if (!plan.ok) throw new Error(plan.error);
  return {
    plan,
    action: {
      kind: 'adjust',
      // The requestId stays with the queued request, so a retry after a lost response is applied once.
      request: { method: 'POST', path: '/inventory/adjustments', body: { ...plan.request, ...(requestId ? { requestId } : {}) } },
      movements: [{ productId: input.productId, quantity: plan.change, ...(plan.pieces ? { pieces: plan.pieces.change } : {}), type: plan.request.type, note: [plan.request.note, 'pending sync'].filter(Boolean).join(' · ') }],
    },
  };
}

/** Shop details, saved on the phone and sent with the sync. */
export function planBusinessDetails(view: OfflineSnapshot, input: BusinessDetailsInput): PlannedAction {
  if (input.name !== undefined && !input.name.trim()) throw new Error('Enter the shop name.');
  const business = { ...view.business, ...input } as BusinessDetails;
  return { kind: 'business', request: { method: 'PATCH', path: `/businesses/${encodeURIComponent(view.business.id)}`, body: { ...input } }, business };
}

/** Whether members may see purchase prices, saved on the phone and sent with the sync. */
export function planPricingAccess(view: OfflineSnapshot, membersCanViewPurchasePrice: boolean): PlannedAction {
  return { kind: 'pricing', request: { method: 'PATCH', path: `/businesses/${encodeURIComponent(view.business.id)}/pricing-access`, body: { membersCanViewPurchasePrice } }, membersCanViewPurchasePrice };
}

/** Puts an action's effect on a copy of the business: the bill, the stock and its history, the shop. */
export function applyAction(view: OfflineSnapshot, action: PlannedAction, operationId: string, at: string) {
  if (action.record && action.bill) {
    const list = (action.bill.kind === 'sale' ? view.sales : view.purchases) as TransactionRecord[];
    // A bill made on this phone may have synced since: find it by its requestId too.
    const index = list.findIndex((entry) => entry.id === action.bill!.id || (!!action.bill!.requestId && entry.requestId === action.bill!.requestId));
    // The bill keeps its own sync state: a synced bill with a change waiting can still be paid, returned or edited.
    if (index >= 0) list[index] = { ...action.record, id: list[index].id, requestId: list[index].requestId, syncState: list[index].syncState, syncError: list[index].syncError } as TransactionRecord;
  }
  for (const [position, movement] of (action.movements ?? []).entries()) {
    let stock = view.inventory.find((entry) => entry.productId === movement.productId);
    const balance = round3(Number(stock?.quantity ?? 0) + movement.quantity);
    if (stock) stock.quantity = balance; else view.inventory.push(stock = { productId: movement.productId, quantity: balance, createdAt: at, updatedAt: at });
    const pieces = movePieces(stock, movement.pieces);
    const item = product(view, movement.productId);
    if (item) view.inventoryActivity.unshift({ id: `${operationId}_${position}`, productId: item.id, type: movement.type, quantity: Math.abs(movement.quantity), balanceAfter: balance, ...(pieces === undefined ? {} : { pieceCount: movement.pieces, pieceBalanceAfter: pieces }), createdAt: at, note: movement.note, product: item } as never);
  }
  if (action.business) view.business = { ...view.business, ...action.business };
  if (action.membersCanViewPurchasePrice !== undefined) view.access = { ...view.access, membersCanViewPurchasePrice: action.membersCanViewPurchasePrice };
}

/** A short name for an action on the Sync screen. */
export function actionLabel(action: Pick<PlannedAction, 'kind' | 'bill'>): string {
  const bill = action.bill?.kind === 'purchase' ? 'purchase' : 'sale';
  switch (action.kind) {
    case 'payment': return `Payment on a ${bill}`;
    case 'cancel': return `Cancelled ${bill}`;
    case 'return': return action.bill?.kind === 'purchase' ? 'Purchase return' : 'Sales return';
    case 'edit': return `Edited ${bill} items`;
    case 'adjust': return 'Stock adjustment';
    case 'business': return 'Shop details';
    case 'pricing': return 'Purchase price setting';
  }
}

