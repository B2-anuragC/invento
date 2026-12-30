import { useState } from "react";
import {
  STOCK_ADJUSTMENT_MODES,
  STOCK_ADJUSTMENT_NOTE_MAX,
  isAluminiumSection,
  piecesSuffix,
  planStockAdjustment,
  reasonsForMode,
  stockAdjustmentModeLabels,
  stockAdjustmentReasonLabels,
  type StockAdjustmentMode,
  type StockAdjustmentReason,
} from "@invento/shared";
import { api } from "./api";
import { type Row } from "./components";
import { stockAmount } from "./stock-unit";

const quantityLabels: Record<StockAdjustmentMode, string> = {
  count: "Counted quantity",
  add: "Quantity to add",
  remove: "Quantity to remove",
};

const pieceLabels: Record<StockAdjustmentMode, string> = { count: "Counted pieces", add: "Pieces to add", remove: "Pieces to remove" };

/**
 * Set the counted stock (the difference is recorded), or add or remove stock,
 * with a reason. A count is checked against the latest stock when it is saved.
 */
export function StockAdjustment({ shopId, products, stock, saved }: { shopId: string; products: Row[]; stock: Row[]; saved: (message: string) => void }) {
  const withStock = products.filter((p) => stock.some((s) => s.productId === p.id));
  const [productId, setProductId] = useState(String(withStock[0]?.id ?? ""));
  const [mode, setMode] = useState<StockAdjustmentMode>("count");
  const [quantity, setQuantity] = useState("");
  const [pieces, setPieces] = useState("");
  const [reason, setReason] = useState<StockAdjustmentReason>("COUNT_CORRECTION");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!withStock.length) return <p className="muted">Record opening stock for a product before adjusting it.</p>;
  const product = withStock.find((p) => p.id === productId) ?? withStock[0];
  const row = stock.find((s) => s.productId === product.id);
  const current = row?.quantity ?? "0";
  // Sections are counted in kg and pieces; a blank one stays as it is.
  const section = isAluminiumSection(product as { finishId?: string | null });
  const piecesOf = (from: Row | undefined) => (section ? { currentPieces: (from?.pieceCount as number | null | undefined) ?? null, pieces } : {});
  const reasons = reasonsForMode(mode);
  const chosenReason = reasons.includes(reason) ? reason : "COUNT_CORRECTION";
  const input = { productId: String(product.id), mode, quantity, reason: chosenReason, note, unit: String(product.unit), piecesPerUnit: product.piecesPerUnit as number | null | undefined };
  const typed = quantity !== "" || (section && pieces !== "");
  const preview = typed ? planStockAdjustment({ ...input, currentStock: String(current), ...piecesOf(row) }) : null;
  const amount = (value: number | string) => stockAmount(value, product.unit);
  return (
    <form
      className="panel"
      aria-label="Adjust stock"
      onSubmit={async (event) => {
        event.preventDefault();
        setError("");
        setBusy(true);
        try {
          // Work the difference out from the latest stock, not the table loaded earlier.
          const live = await api<Row>(`/inventory/${encodeURIComponent(String(product.id))}`, { headers: { "X-Business-Id": shopId } });
          const plan = planStockAdjustment({ ...input, currentStock: String(live.quantity ?? "0"), ...piecesOf(live) });
          if (!plan.ok) return setError(plan.error);
          await api("/inventory/adjustments", { method: "POST", headers: { "X-Business-Id": shopId }, body: JSON.stringify(plan.request) });
          setQuantity("");
          setPieces("");
          setNote("");
          saved(`Stock updated: ${String(product.name)} is now ${plan.pieces ? `${amount(plan.after)}${piecesSuffix(plan.pieces.after)}` : `${amount(plan.after)} (${amount(Math.abs(plan.change))} ${plan.change > 0 ? "added" : "removed"})`}.`);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>Adjust stock</h3>
      <div className="shop-fields">
        <label>
          Product
          <select value={String(product.id)} onChange={(e) => { setProductId(e.target.value); setPieces(""); setError(""); }}>
            {withStock.map((p) => (
              <option key={String(p.id)} value={String(p.id)}>
                {String(p.name)} · {String(p.sku)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Action
          <select value={mode} onChange={(e) => { setMode(e.target.value as StockAdjustmentMode); setError(""); }}>
            {STOCK_ADJUSTMENT_MODES.map((m) => <option key={m} value={m}>{stockAdjustmentModeLabels[m]}</option>)}
          </select>
        </label>
        <label>
          {quantityLabels[mode]} ({stockAmount(2, product.unit).replace(/^2 /, "")})
          <input inputMode="decimal" required={!section || pieces === ""} value={quantity} onChange={(e) => { setQuantity(e.target.value.trim()); setError(""); }} />
        </label>
        {section && (
          <label>
            {pieceLabels[mode]}
            <input inputMode="numeric" value={pieces} onChange={(e) => { if (/^\d{0,8}$/.test(e.target.value)) setPieces(e.target.value); setError(""); }} />
          </label>
        )}
        <label>
          Reason
          <select value={chosenReason} onChange={(e) => { setReason(e.target.value as StockAdjustmentReason); setError(""); }}>
            {reasons.map((r) => <option key={r} value={r}>{stockAdjustmentReasonLabels[r]}</option>)}
          </select>
        </label>
        <label>
          Note{chosenReason === "OTHER" ? "" : " (optional)"}
          <input value={note} maxLength={STOCK_ADJUSTMENT_NOTE_MAX} onChange={(e) => { setNote(e.target.value); setError(""); }} />
        </label>
      </div>
      <p className="muted">
        Current stock: {amount(String(current))}
        {section ? piecesSuffix(row?.pieceCount as number | null | undefined) || " (pieces not counted yet)" : ""}.
        {mode === "count" ? " The difference from the current stock is recorded." : ""}
        {preview?.ok && preview.pieces ? ` After saving: ${amount(preview.after)}${piecesSuffix(preview.pieces.after)}.` : preview?.ok ? ` After saving: ${amount(preview.after)} (${amount(Math.abs(preview.change))} ${preview.change > 0 ? "added" : "removed"}).` : ""}
      </p>
      {(error || (preview && !preview.ok)) && (
        <p role="alert" className="error">{error || (preview && !preview.ok ? preview.error : "")}</p>
      )}
      <div className="actions">
        <button disabled={busy}>{busy ? "Saving…" : "Save adjustment"}</button>
      </div>
    </form>
  );
}
