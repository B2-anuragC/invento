import { useEffect, useRef, useState } from "react";
import { SHOP_ID_MAX, SHOP_NAME_MAX, backupSummary, canCreateShop, shopIdFrom, type BackupPreview } from "@invento/shared";
import { api, type PanelAccess } from "./api";
import { shopIdHint } from "./registration";
import { restoreFailure } from "./restore-retry";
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
  // The shop already has records, so a restore into it would be refused.
  const [hasData, setHasData] = useState(false);
  // The last restore was refused because the shop has data: offer a new shop.
  const [suggestNew, setSuggestNew] = useState(false);
  const existingShopId = target.kind === "existing" ? target.shopId : "";
  useEffect(() => {
    if (!existingShopId) return;
    let current = true;
    // The same check the restore makes: any product, supplier, bill, stock
    // movement or customer (the walk-in aside) means the shop is not empty.
    api<{ empty: boolean }>("/backup/target", { headers: { "X-Business-Id": existingShopId } })
      .then((status) => {
        if (current) setHasData(!status.empty);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [existingShopId]);

  /** Forgets the chosen file, so choosing the same one again uploads it afresh. */
  function forgetFile() {
    setPreview(null);
    if (input.current) input.current.value = "";
  }

  async function choose(file: File | undefined) {
    setPreview(null);
    setError("");
    setDone("");
    setSuggestNew(false);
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
    setSuggestNew(false);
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
      const failure = restoreFailure(err as Error & { status?: number });
      setError(failure.message);
      if (failure.chooseAgain) forgetFile();
      if (failure.shopHasData) {
        setHasData(true);
        setSuggestNew(true);
      }
    } finally {
      setProgress("");
    }
  }

  const blocked = target.kind === "existing" && hasData;
  const ready = target.kind === "existing" ? !hasData : canCreateShop({ name, shopId: shopIdFrom(slug) });
  const idHint = target.kind === "new" && preview ? shopIdHint(name, slug) : "";
  return (
    <section className="panel backup-panel" aria-labelledby="backup-restore">
      <h2 id="backup-restore">{target.kind === "new" ? "Restore a shop from a backup" : "Restore a backup into this shop"}</h2>
      <p className="muted">
        {target.kind === "new"
          ? "Choose a backup .zip file made by Invento. It becomes a new shop that you own, with every product, image, bill and payment exactly as it was."
          : "Only works while this shop has no products, customers, suppliers or bills of its own. Team members are not part of a backup."}
      </p>
      {blocked && (
        <p className="notice">
          This shop already has records, so a backup cannot be restored into it. <a href="#/setup">Restore it as a new shop</a> instead.
        </p>
      )}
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
                <input
                  value={slug}
                  maxLength={SHOP_ID_MAX}
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={idHint ? true : undefined}
                  aria-describedby={idHint ? "restore-shop-id-hint" : undefined}
                  onChange={(e) => setSlug(e.target.value)}
                />
                {idHint && (
                  <span id="restore-shop-id-hint" className="form-hint error">
                    {idHint}
                  </span>
                )}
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
          {suggestNew && (
            <>
              {" "}
              <a href="#/setup">Restore as a new shop</a>
            </>
          )}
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
