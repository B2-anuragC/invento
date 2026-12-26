import { useRef, useState } from "react";
import { SHOP_ID_MAX, SHOP_NAME_MAX, backupSummary, canCreateShop, shopIdFrom, type BackupPreview } from "@invento/shared";
import type { PanelAccess } from "./api";
import { backupDate, backupFileProblem, downloadBackup, restoreAsNewShop, restoreBackup, saveBlob, uploadBackup } from "./backup-model";

/** Downloads the whole shop (records, images, history) as one .zip file. */
export function BackupDownload({ shop }: { shop: { id: string; slug?: string } }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  return (
    <section className="panel backup-panel" aria-labelledby="backup-download">
      <h2 id="backup-download">Download full backup</h2>
      <p className="muted">
        One .zip file with everything in this shop: products with their images, stock and its history, sales, purchases, returns, payments, customers,
        suppliers, shop settings, bill-scan names and the activity log. Restore it as a new shop on any Invento account or server to get an exact copy.
      </p>
      <p className="form-hint">The file holds every price and contact in your shop. Keep it somewhere safe.</p>
      <button
        className="primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setMessage(null);
          try {
            const { blob, name } = await downloadBackup(shop);
            saveBlob(blob, name);
            setMessage({ text: `Saved ${name} (${(blob.size / 1024 / 1024).toFixed(1)} MB).`, ok: true });
          } catch (error) {
            setMessage({ text: (error as Error).message, ok: false });
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Preparing backup…" : "Download full backup"}
      </button>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={message.ok ? "success" : "error"}>
          {message.text}
        </p>
      )}
    </section>
  );
}

/** What a chosen backup holds, before anything is restored. */
function PreviewCard({ preview }: { preview: BackupPreview }) {
  return (
    <div className="backup-preview">
      <p>
        <strong>{preview.shop.name}</strong> <span className="muted">· backup made {backupDate(preview.exportedAt)}</span>
      </p>
      <dl className="backup-counts">
        {backupSummary(preview.counts).map((item) => (
          <div key={item.label}>
            <dt>{item.label}</dt>
            <dd>{item.count.toLocaleString("en-IN")}</dd>
          </div>
        ))}
      </dl>
      {preview.warnings.map((warning) => (
        <p key={warning} className="notice">
          {warning}
        </p>
      ))}
    </div>
  );
}

type RestoreTarget = { kind: "new"; onRestored: (shopId: string, access: PanelAccess) => void } | { kind: "existing"; shopId: string; onRestored: () => void };

/**
 * Restores a backup: choose the .zip, see what it holds (the server has
 * checked it completely by then), then restore as a new shop, or into this
 * shop when it is still empty. Nothing changes unless every record restores.
 */
export function BackupRestore({ target }: { target: RestoreTarget }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function choose(file: File | undefined) {
    setPreview(null);
    setError("");
    setDone("");
    if (!file) return;
    const problem = backupFileProblem(file);
    if (problem) return setError(problem);
    setProgress("Uploading and checking the backup…");
    try {
      const checked = await uploadBackup(file, file.name);
      setPreview(checked);
      setName(checked.shop.name);
      setSlug(checked.shop.slug);
    } catch (err) {
      setError((err as Error).message);
      if (input.current) input.current.value = "";
    } finally {
      setProgress("");
    }
  }

  async function restore() {
    if (!preview) return;
    setError("");
    setProgress("Restoring… this can take a few minutes for a large shop.");
    try {
      if (target.kind === "new") {
        const { shop, access } = await restoreAsNewShop(preview.importId, name, shopIdFrom(slug));
        target.onRestored(shop.id, access);
      } else {
        await restoreBackup(preview.importId, { target: "existing", businessId: target.shopId });
        setDone(`Restored ${preview.shop.name} into this shop.`);
        setPreview(null);
        target.onRestored();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setProgress("");
    }
  }

  const ready = target.kind === "existing" || canCreateShop({ name, shopId: shopIdFrom(slug) });
  return (
    <section className="panel backup-panel" aria-labelledby="backup-restore">
      <h2 id="backup-restore">{target.kind === "new" ? "Restore a shop from a backup" : "Restore a backup into this shop"}</h2>
      <p className="muted">
        {target.kind === "new"
          ? "Choose a backup .zip file made by Invento. It becomes a new shop that you own, with every product, image, bill and payment exactly as it was."
          : "Only works while this shop has no products, customers, suppliers or bills of its own. Team members are not part of a backup."}
      </p>
      <label>
        <span className="muted">Backup file (.zip) </span>
        <input ref={input} type="file" accept=".zip,application/zip" disabled={!!progress} onChange={(e) => choose(e.target.files?.[0])} />
      </label>
      {preview && (
        <>
          <PreviewCard preview={preview} />
          {target.kind === "new" && (
            <div className="backup-fields">
              <label>
                New shop name
                <input value={name} maxLength={SHOP_NAME_MAX} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                Unique shop ID
                <input value={slug} maxLength={SHOP_ID_MAX} autoCapitalize="none" spellCheck={false} onChange={(e) => setSlug(e.target.value)} />
              </label>
              <p className="form-hint">If this shop already exists on this server, choose a different shop ID, e.g. {shopIdFrom(`${preview.shop.slug}-copy`)}.</p>
            </div>
          )}
          <button className="primary" disabled={!!progress || !ready} onClick={restore}>
            {target.kind === "new" ? "Restore as a new shop" : "Restore into this shop"}
          </button>
          <p className="form-hint">Records are added as yours; who made each bill is not kept. The upload is kept for one hour.</p>
        </>
      )}
      {progress && (
        <p role="status" className="muted">
          {progress}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="success">
          {done}
        </p>
      )}
    </section>
  );
}

/** The workspace's Data tab: backups are for the shop's owner only. */
export function ShopDataSection({ shop, refresh }: { shop: { id: string; slug?: string }; refresh: () => void }) {
  return (
    <>
      <BackupDownload shop={shop} />
      <BackupRestore target={{ kind: "existing", shopId: shop.id, onRestored: refresh }} />
    </>
  );
}
