import { CancelBill } from "./cancel-bill";
import { ShopDataSection } from "./backup-panel";
import { BillEdited, EditBillItems } from "./edit-bill-items";
import { editedSummary } from "./bill-edit";
import { BillNotes, ReturnItems } from "./return-items";
import { hasReturns, noteName, noteRows, returnSummary, type Bill } from "./bill-returns";
import { StockAdjustment } from "./stock-adjustment";
import { SaleCreator } from "./sale-creator";
import { billGstLabel, chargeGstSwitch, saleTotals, type SaleProduct } from "./sale-model";
import { GST_STATES, inventoryMovementLabel, inventoryMovementNote, isAluminiumSection, isFinishStock, OLD_ALUMINIUM_BILL_MESSAGE, pieceLengthError, pieceLengthOf, SECTION_UNIT, sectionProductError, type AluminiumFinishRecord, type EffectiveAccess, type MembershipRecord, type Permission, hasTeam } from "@invento/shared";
import { firstFieldError } from "./form-validation";
import { codeName, formatCell, quantity, unitName } from "./format";
import { billRow, partyBalances, partyBalanceText, type DetailBill } from "./bill-details";
import { BillView, PartyView } from "./record-details";
import { AluminiumPanel, SectionFields, type SectionChoice } from "./aluminium";
import { billableProducts, bundleDraftsKg, bundleTexts, isOldAluminiumBill, sectionQuantity, sectionsOfFinish, sectionText, weighedBody, weighedError, type SectionProduct, type WeighedDraft } from "./aluminium-model";
import { BundleRows } from "./section-rows";
import { AccessManagement } from "./access-management";
import { shopPageTitle } from "./page-title";
import React, { useId, useRef, useState } from "react";
import { PAGE_SIZES, pageOf, pageSummary, searchRows } from "./table-view";
import { api, type PanelAccess } from "./api";
import { changedFields, istDateInput } from "./transaction-edit";
import { ShopActivity } from "./activity-log";
import { ImportPanel } from "./import-panel";
import { SupplierOffer, type SupplierOfferValue } from "./supplier-offer";
import { keptLoadAfter, NO_STOCK_MARK, noStockNote, noStockSetUp, purchaseChoices, type KeptLoad } from "./workspace-model";
import {
  label,
  Notice,
  useLoad,
  Manage,
  status,
  type Row,
} from "./components";

type Field = {
  key: string;
  /** Labelled choices with a blank "Not set" option, for optional selects. */
  choices?: { value: string; label: string }[];
  title?: string;
  required?: boolean;
  options?: string[];
  type?: string;
  max?: number;
};
const field = (key: string, required = false, options?: string[]): Field => ({
  key,
  required,
  options,
});
const personFields = [
  field("name", true),
  field("contactName"),
  { key: "phone", type: "tel" },
  { key: "email", type: "email" },
  field("address"),
  { key: "gstin", title: "GSTIN", type: "gstin", max: 20 },
];
const stateChoices = Object.entries(GST_STATES)
  .map(([value, name]) => ({ value, label: `${name} (${value})` }))
  .sort((a, b) => a.label.localeCompare(b.label));
const productFields = [
  field("name", true),
  field("sku", true),
  field("unit", true, [
    "PIECE",
    "KG",
    "GRAM",
    "LITRE",
    "MILLILITRE",
    "METRE",
    "SQUARE_FOOT",
    "FOOT",
    "PACK",
    "BOX",
    "DOZEN",
    "OTHER",
  ]),
  field("purchasePrice", true),
  field("sellingPrice", true),
  field("minimumStock", true),
  { key: "gstRate", title: "GST rate (%)", type: "gst-rate", required: true, max: 6 },
  { key: "hsnCode", title: "HSN code", type: "hsn", max: 10 },
  field("barcode"),
  field("category"),
  field("subcategory"),
];
const sections = [
  "overview",
  "products",
  "customers",
  "suppliers",
  "sales",
  "purchases",
  "inventory",
  "aluminium",
  "activity",
  "team",
  "settings",
  "data",
];
// One tab for members and roles; the old "roles" link opens it.
const sectionTitles: Record<string, string> = { team: "Team and roles", data: "Backup & restore" };
const overviewTitles: Record<string, string> = {
  todaySales: "Sales today",
  todayPurchases: "Purchases today",
  saleCount: "Sales bills today",
  purchaseCount: "Purchase bills today",
  productCount: "Active products",
  lowStockCount: "Products low on stock",
};

async function shopApi<T>(id: string, path: string, init: RequestInit = {}) {
  return api<T>(path, {
    ...init,
    headers: { ...init.headers, "X-Business-Id": id },
  });
}

function Editor({
  title,
  fields,
  initial = {},
  save,
  cancel,
  submitLabel = "Save changes",
  children,
}: {
  title: string;
  fields: Field[];
  initial?: Row;
  save: (data: Row) => Promise<void>;
  cancel?: () => void;
  submitLabel?: string;
  /** Extra inputs kept by the caller (such as a supplier's product list), shown under the fields. */
  children?: React.ReactNode;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="panel shop-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const values = Object.fromEntries(
          new FormData(e.currentTarget).entries(),
        );
        const data = Object.fromEntries(
          Object.entries(values).filter(
            ([key, value]) => value !== "" || initial[key] != null,
          ),
        );
        const invalid = firstFieldError(fields, values);
        if (invalid) {
          setError(invalid);
          return;
        }
        setBusy(true);
        setError("");
        try {
          await save(data);
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>{title}</h2>
      <div className="shop-fields">
        {fields.map((f) => (
          <label key={f.key}>
            {f.title || label(f.key)}
            {f.required ? " *" : ""}
            {f.choices ? (
              <select name={f.key} defaultValue={String(initial[f.key] ?? "")}>
                <option value="">Not set</option>
                {f.choices.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </select>
            ) : f.options ? (
              <select
                name={f.key}
                defaultValue={String(initial[f.key] ?? f.options[0])}
                required={f.required}
              >
                {f.options.map((o) => (
                  <option key={o} value={o}>
                    {label(o.replaceAll("_", " ").toLowerCase())}
                  </option>
                ))}
              </select>
            ) : (
              <input
                name={f.key}
                type={f.type === "gstin" || f.type === "hsn" || f.type === "gst-rate" ? "text" : f.type || "text"}
                inputMode={f.type === "hsn" ? "numeric" : f.type === "gst-rate" ? "decimal" : undefined}
                style={f.type === "gstin" ? { textTransform: "uppercase" } : undefined}
                required={f.required}
                maxLength={f.max ?? 160}
                defaultValue={String(initial[f.key] ?? "")}
              />
            )}
          </label>
        ))}
      </div>
      {children}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button className="primary" disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </button>
        {cancel && (
          <button type="button" onClick={cancel} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function Records({
  rows,
  keys,
  titles,
  edit,
  view,
}: {
  rows: Row[];
  keys: string[];
  titles?: Record<string, string>;
  edit?: (row: Row) => void;
  view?: (row: Row) => void;
}) {
  const actions = !!(edit || view);
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]);
  const found = searchRows(rows, keys, query, formatCell);
  const shown = pageOf(found, page, pageSize);
  return (
    <section className="panel">
      {(rows.length > 0 || query) && (
        <div className="table-tools">
          <form role="search" onSubmit={(e) => e.preventDefault()}>
            <label className="sr-only" htmlFor={searchId}>
              Search this table
            </label>
            <input
              id={searchId}
              type="search"
              placeholder="Search…"
              value={query}
              maxLength={100}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
            />
          </form>
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {keys.map((k) => (
                <th key={k}>{titles?.[k] ?? (k === "sku" ? "SKU" : label(k))}</th>
              ))}
              {actions && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {shown.rows.map((row, i) => (
              <tr key={String(row.id ?? i)}>
                {keys.map((k) => (
                  <td key={k}>
                    {k === "status" ? (
                      <span
                        className={`badge ${row[k] === "ACTIVE" || row[k] === "COMPLETED" ? "active" : row[k] === "INACTIVE" || row[k] === "CANCELLED" ? "inactive" : ""}`}
                      >
                        {codeName(row[k])}
                      </span>
                    ) : (
                      formatCell(k, row[k])
                    )}
                  </td>
                ))}
                {actions && (
                  <td className="row-actions">
                    {view && (
                      <button onClick={() => view(row)} aria-label={`View ${String(row.documentNumber ?? row.name ?? "details")}`}>
                        View
                      </button>
                    )}
                    {edit &&
                      (row.isWalkIn || row.status === "CANCELLED" ? (
                        <span className="muted">{row.isWalkIn ? "Built in" : view ? "" : "—"}</span>
                      ) : (
                        <button onClick={() => edit(row)} aria-label={`Edit ${String(row.documentNumber ?? row.name ?? "record")}`}>Edit</button>
                      ))}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className="notice">No records yet.</p>}
      {rows.length > 0 && !found.length && <p className="notice">Nothing matches “{query.trim()}”.</p>}
      {found.length > 0 && (
        <footer className="pagination">
          <span role="status">{pageSummary(shown, !!query.trim())}</span>
          {rows.length > PAGE_SIZES[0] && (
            <>
              <select
                aria-label="Rows per page"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
              >
                {PAGE_SIZES.map((size) => (
                  <option key={size}>{size}</option>
                ))}
              </select>
              <button disabled={shown.page === 1} onClick={() => setPage(shown.page - 1)}>
                Previous
              </button>
              <span className="page-number">
                Page {shown.page} of {shown.pages}
              </span>
              <button disabled={shown.page === shown.pages} onClick={() => setPage(shown.page + 1)}>
                Next
              </button>
            </>
          )}
        </footer>
      )}
    </section>
  );
}

export function ShopWorkspace({
  shops: signedInShops,
  platform,
  requestedId,
  initialSection,
  onFreshShops,
}: {
  shops: PanelAccess["shops"];
  platform: boolean;
  requestedId?: string;
  initialSection?: string;
  /** Hands the fetched list up, so the route guard and setup page stop using the one from sign-in. */
  onFreshShops?: (shops: PanelAccess["shops"]) => void;
}) {
  // The list from sign-in goes stale when a member is removed or added: fetch it again on every visit.
  const [freshShops, setFreshShops] = useState<PanelAccess["shops"] | null>(null);
  React.useEffect(() => {
    if (platform) return;
    let current = true;
    api<PanelAccess>("/auth/panel-access")
      .then((access) => {
        if (!current) return;
        setFreshShops(access.shops);
        onFreshShops?.(access.shops);
      })
      // Offline or failing: keep showing the list from sign-in.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [platform]);
  const shops = freshShops ?? signedInShops;
  const permittedId =
    requestedId && (platform || shops.some((shop) => shop.id === requestedId));
  // An account with one shop has nothing to choose: open it.
  const id = permittedId ? requestedId : !requestedId && !platform && shops.length === 1 ? shops[0].id : undefined;
  if (requestedId && !id)
    return (
      <p role="alert" className="notice">
        This shop is not linked to your account.{" "}
        <a href="#/shops">Go to your shop</a>
      </p>
    );
  return (
    <>
      {!id && (
        <div className="page-heading">
          <div>
            <h1>Choose your shop</h1>
          </div>
        </div>
      )}
      {id ? (
        <Shop
          key={`${id}/${initialSection || "overview"}`}
          id={id}
          initialSection={initialSection}
          platform={platform}
          shops={shops}
        />
      ) : platform ? (
        <p>
          <a href="#/businesses">
            Choose a business from the business directory<span aria-hidden> →</span>
          </a>
        </p>
      ) : !shops.length ? (
        <p className="notice">
          No shop is linked to this account now.{" "}
          <a href="#/setup">Set up your shop</a>
        </p>
      ) : (
        <div className="business-picker">
          {shops.map((shop) => (
            <a
              className="business-choice"
              key={shop.id}
              href={`#/shops/${encodeURIComponent(shop.id)}`}
            >
              <strong>{shop.name}</strong>
              <span className="business-choice-action">
                Open shop<span aria-hidden> →</span>
              </span>
            </a>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Loads what the workspace is built on and refreshes it with `revision`. A
 * failed refresh keeps the last good data (so open forms are not lost) and
 * reports it as `stale`; 403 or 404 reports the access as `lost`.
 */
function useKeptLoad<T>(path: string, revision: number) {
  const [state, setState] = useState<KeptLoad<T>>({ loading: true });
  const [retry, setRetry] = useState(0);
  React.useEffect(() => {
    let current = true;
    api<T>(path)
      .then((data) => {
        if (current) setState((previous) => keptLoadAfter(previous, { data }));
      })
      .catch((error: Error & { status?: number }) => {
        if (current) setState((previous) => keptLoadAfter(previous, { error: error.message, status: error.status }));
      });
    return () => {
      current = false;
    };
  }, [path, revision, retry]);
  return { ...state, retry: () => setRetry((v) => v + 1) };
}

function Shop({
  id,
  initialSection = "overview",
  platform = false,
  shops,
}: {
  id: string;
  platform?: boolean;
  shops: PanelAccess["shops"];
  initialSection?: string;
}) {
  const [revision, setRevision] = useState(0);
  const access = useKeptLoad<EffectiveAccess>(`/businesses/${encodeURIComponent(id)}/access/me`, revision);
  const business = useKeptLoad<Row>(
    `${platform ? "/platform-admin" : ""}/businesses/${encodeURIComponent(id)}`,
    revision,
  );
  const [section, setSection] = useState(initialSection);
  React.useEffect(() => {
    const refresh = () => setRevision((v) => v + 1);
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 15000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  const sectionPermission: Record<string, Permission> = {
    overview: "reports.view",
    products: "products.view",
    customers: "customers.view",
    suppliers: "suppliers.view",
    sales: "sales.view",
    purchases: "purchases.view",
    inventory: "inventory.view",
    aluminium: "inventory.view",
    activity: "audit.view",
    team: "members.view",
    settings: "business.update",
    data: "business.update",
  };
  const can = (p: Permission) => !!access.data?.permissions.includes(p);
  const [members, setMembers] = useState<MembershipRecord[]>([]);
  const canSeeMembers = can("members.view");
  React.useEffect(() => {
    if (platform || !canSeeMembers) return;
    let current = true;
    api<MembershipRecord[]>(`/businesses/${encodeURIComponent(id)}/access/members`)
      .then((result) => {
        if (current) setMembers(result);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [id, platform, canSeeMembers]);
  // Members or roles alone are enough for the Team and roles tab.
  // Backups hold every price and contact: the shop's owner only, never platform support.
  const isOwner = !platform && access.data?.role === "OWNER";
  const requested = section === "roles" ? "team" : section;
  // Only the owner uses the shop: leave the team tab out. Its address (…/team) still opens it.
  const team = platform || hasTeam(access.data, members);
  const visible = sections.filter((s) =>
    s === "data" ? isOwner : s === "team" ? (team || requested === "team") && (can("members.view") || can("roles.view")) : can(sectionPermission[s]),
  );
  const active = visible.includes(requested) ? requested : visible[0];
  const shopName = business.data ? String(business.data.name) : undefined;
  React.useEffect(() => {
    document.title = shopPageTitle(
      active ? (sectionTitles[active] ?? label(active)) : "Shop",
      shopName,
    );
  }, [active, shopName]);
  // Removed from the shop (or it is gone) while it was open: say so, and lead back to a fresh list.
  if (access.lost && !platform)
    return (
      <div role="alert" className="notice">
        <p>
          <strong>You no longer have access to this shop.</strong> The owner may have removed you, or the shop was closed.
        </p>
        <button className="primary" onClick={() => (location.hash = "/shops")}>
          Back to your shop
        </button>
      </div>
    );
  const stale = access.stale || business.stale;
  return (
    <>
      {(platform || shops.length > 1) && (
        <a className="back" href={platform ? "#/businesses" : "#/shops"}>
          <span aria-hidden>← </span>{platform ? "Back to businesses" : "All shops"}
        </a>
      )}
      {business.data && (
        <div className="business-header">
          <div>
            <h1>{String(business.data.name)}</h1>
            {platform && <p>Business workspace · Operations, team and access</p>}
          </div>
          <div className="header-actions">
            {!platform && shops.length > 1 && (
              <select
                aria-label="Selected shop"
                value={id}
                onChange={(event) => {
                  location.hash = `/shops/${encodeURIComponent(event.target.value)}`;
                }}
              >
                {shops.map((shop) => (
                  <option key={shop.id} value={shop.id}>
                    {shop.name}
                  </option>
                ))}
              </select>
            )}
            {platform && status(business.data.isActive)}
            {platform && (
              <Manage
                kind="businesses"
                id={id}
                active={Boolean(business.data.isActive)}
                updated={() => setRevision((v) => v + 1)}
              />
            )}
          </div>
        </div>
      )}
      {platform && <Notice {...business} />}
      {stale && (
        <p role="status" className="notice">
          Couldn&apos;t refresh just now: {stale.replace(/\.$/, "")}. Showing what was last loaded; it will try again shortly.
        </p>
      )}
      {business.data?.isActive === false ? (
        <p className="notice">
          This business is suspended. Reactivate it to manage its operations.
        </p>
      ) : (
        <Notice {...access} />
      )}
      {access.data && business.data?.isActive !== false && (
        <>
          <div className="tabs" role="tablist" aria-label="Shop sections">
            {visible.map((s) => (
              <button
                key={s}
                role="tab"
                aria-selected={active === s}
                onClick={() => setSection(s)}
              >
                {sectionTitles[s] ?? label(s)}
              </button>
            ))}
          </div>
          {active === "activity" ? (
            <ShopActivity id={id} />
          ) : active === "aluminium" ? (
            <AluminiumPanel key={`${id}/${access.data.permissions.join(",")}`} shopId={id} permissions={access.data.permissions} />
          ) : active === "data" ? (
            <ShopDataSection shop={{ id, slug: business.data ? String(business.data.slug) : undefined }} refresh={() => setRevision((v) => v + 1)} />
          ) : active === "team" ? (
            <AccessManagement
              id={id}
              access={access.data}
              refreshAccess={() => setRevision((v) => v + 1)}
            />
          ) : active ? (
            <ShopSection
              key={`${id}/${active}/${access.data.permissions.join(",")}`}
              id={id}
              section={active}
              permissions={access.data.permissions}
              isOwner={isOwner}
              team={team}
            />
          ) : (
            <p>No shop features are assigned. Contact your business owner.</p>
          )}
        </>
      )}
    </>
  );
}

function ShopSection({
  id,
  section,
  permissions,
  isOwner = false,
  team = false,
}: {
  id: string;
  section: string;
  permissions: Permission[];
  isOwner?: boolean;
  /** Someone besides the owner uses the shop, so what members may see matters. */
  team?: boolean;
}) {
  const can = (p: string) => permissions.includes(p as Permission);
  const [revision, setRevision] = useState(0);
  const [editing, setEditingRow] = useState<Row | null>(null);
  // The supplier being edited: the categories and products it sells (purchases are limited to these).
  const [offer, setOffer] = useState<SupplierOfferValue>({ categories: [], productIds: [] });
  // The aluminium section being edited; a blank finish is an ordinary product.
  const [aluminium, setAluminium] = useState<SectionChoice>({ finishId: "", section: "", pieceLengthFeet: "" });
  const finishes = useShopLoad<AluminiumFinishRecord[]>(id, section === "products" ? "/aluminium/finishes" : "");
  // The record opened with "View"; viewing and editing replace each other.
  const [viewing, setViewingRow] = useState<Row | null>(null);
  const setEditing = (row: Row | null) => {
    setViewingRow(null);
    setEditingRow(row);
    setAluminium({ finishId: String(row?.finishId ?? ""), section: String(row?.section ?? ""), pieceLengthFeet: row?.pieceLengthFeet == null ? "" : String(Number(row.pieceLengthFeet)) });
    setOffer({
      categories: Array.isArray(row?.categories) ? (row.categories as string[]) : [],
      productIds: Array.isArray(row?.productIds) ? (row.productIds as string[]) : [],
    });
  };
  const setViewing = (row: Row | null) => {
    setEditingRow(null);
    setViewingRow(row);
  };
  const [message, setMessage] = useState("");
  const refresh = (message = "Saved successfully.") => {
    setRevision((v) => v + 1);
    setEditing(null);
    setMessage(message);
  };
  // Sale and purchase edits show and compare the bill's calendar date in India.
  const dateKey = section === "sales" ? "saleDate" : "purchaseDate";
  const editingInitial: Row = editing
    ? { ...editing, [dateKey]: istDateInput(editing[dateKey]) }
    : {};
  const businessPath = `/businesses/${encodeURIComponent(id)}`;
  const path =
    section === "overview"
      ? "/dashboard/summary"
      : section === "team"
        ? `${businessPath}/users`
        : section === "settings"
          ? businessPath
          : `/${section}`;
  // useLoad uses api directly; include the tenant header through a dedicated loader.
  const result = useShopLoad<Row | Row[]>(id, path, revision);
  // A finish's own kg product is kept on the Aluminium page, not in the catalogue.
  const rows = Array.isArray(result.data) ? (section === "products" ? result.data.filter((row) => !isFinishStock(row as Aluminium)) : result.data) : [];
  const fields =
    section === "products"
      ? productFields
          .filter(
            (f) =>
              (!editing?.id || f.key !== "purchasePrice" || can("pricing.view")) &&
              // A section is always in feet; its price and GST belong to the finish.
              !(aluminium.finishId && ["unit", "purchasePrice", "sellingPrice", "gstRate", "hsnCode"].includes(f.key)),
          )
          .map((f) => (aluminium.finishId && f.key === "minimumStock" ? { ...f, title: "Low-stock level (feet)" } : f))
      : personFields;
  const catalog = ["products", "customers", "suppliers"].includes(section);
  // A customer's or supplier's balance comes from their bills.
  const billKind = section === "customers" ? "sale" : "purchase";
  const people = section === "customers" || section === "suppliers";
  const bills = useShopLoad<Row[]>(
    id,
    people && can(section === "customers" ? "sales.view" : "purchases.view") ? (section === "customers" ? "/sales" : "/purchases") : "",
    revision,
  );
  const balances = partyBalances(billKind, (bills.data ?? []) as unknown as DetailBill[]);
  // Products to choose a supplier's list from; without them the list is left as it is.
  const offerProducts = useShopLoad<Row[]>(id, section === "suppliers" && can("products.view") ? "/products" : "", revision);
  const offerEditable = section === "suppliers" && !!offerProducts.data;
  // Purchase amounts are hidden without cost prices, so suppliers then have no Balance column.
  const showBalance = !!bills.data && (section === "customers" || can("pricing.view"));
  const billKindOfSection = section === "sales" ? "sale" : "purchase";
  // Owners and admins change a saved bill's items; a purchase's also need cost prices.
  const mayEditItems = can(`${section}.edit`) && (section === "sales" || can("pricing.view"));
  // Bills that list aluminium sections by weight, the old way, can only be viewed.
  const billProducts = useShopLoad<Row[]>(id, ["sales", "purchases", "inventory"].includes(section) && can("products.view") ? "/products" : "");
  const inactiveProducts = useShopLoad<Row[]>(id, ["sales", "purchases", "inventory"].includes(section) && can("products.view") ? "/products?status=INACTIVE" : "");
  const knownProducts = [...(billProducts.data ?? []), ...(inactiveProducts.data ?? [])];
  const oldAluminium = !!editing && ["sales", "purchases"].includes(section) && isOldAluminiumBill(editing as { items?: { productId?: string; pieceCount?: number | null }[] }, knownProducts);
  return (
    <>
      <Notice {...result} />
      {message && (
        <p className="success" role="status">
          {message}
        </p>
      )}
      {section === "overview" && result.data && !Array.isArray(result.data) && (
        <>
          <p className="muted">Today · Asia/Kolkata</p>
          <div className="metrics">
            {[
              "todaySales",
              "todayPurchases",
              "saleCount",
              "purchaseCount",
              "productCount",
              "lowStockCount",
            ].map((k) => (
              <article className="metric" key={k}>
                <p>{overviewTitles[k]}</p>
                <strong>{formatCell(k, (result.data as Row)[k])}</strong>
              </article>
            ))}
          </div>
        </>
      )}
      {catalog && (
        <>
          <div className="section-heading">
            <div>
              <h2>{label(section)}</h2>
              <p>
                {rows.length} active {rows.length === 1 ? "record" : "records"}{" "}
                · Manage your business directory
              </p>
            </div>
            <button
              className="primary"
              hidden={!can(`${section}.create`)}
              onClick={() => setEditing(section === "products" ? { gstRate: "0" } : {})}
            >
              + Add{" "}
              {section === "products"
                ? "product"
                : section === "customers"
                  ? "customer"
                  : "supplier"}
            </button>
          </div>
          {section === "products" && can("products.create") && (
            <ImportPanel shopId={id} type="products" done={(message) => { setRevision((v) => v + 1); setMessage(message); }} />
          )}
          {editing && (
            <Editor
              key={String(editing.id || "new")}
              title={editing.id ? "Edit record" : "New record"}
              fields={
                editing.id
                  ? [
                      ...fields,
                      ...(can(`${section}.delete`) ||
                      editing.status === "INACTIVE"
                        ? [field("status", true, ["ACTIVE", "INACTIVE"])]
                        : []),
                    ]
                  : fields
              }
              initial={editing}
              cancel={() => setEditing(null)}
              save={async (data) => {
                if (section === "products" && aluminium.finishId) {
                  const problem = sectionProductError({ unit: SECTION_UNIT, section: aluminium.section, sellingOptions: editing.sellingOptions as unknown[] | undefined }) || pieceLengthError(aluminium.pieceLengthFeet);
                  if (problem) throw new Error(problem);
                  Object.assign(data, aluminium, { unit: SECTION_UNIT, pieceLengthFeet: String(pieceLengthOf(aluminium.pieceLengthFeet)) }, editing.id ? {} : { purchasePrice: "0.00", sellingPrice: "0.00", gstRate: "0" });
                } else if (section === "products" && editing.finishId) Object.assign(data, { finishId: null });
                await shopApi(
                  id,
                  `/${section}${editing.id ? `/${encodeURIComponent(String(editing.id))}` : ""}`,
                  {
                    method: editing.id ? "PATCH" : "POST",
                    body: JSON.stringify(offerEditable ? { ...data, ...offer } : data),
                  },
                );
                // A new record closes the form and returns to the list with what was added.
                refresh(
                  editing.id
                    ? undefined
                    : `${section === "products" ? "Product" : section === "customers" ? "Customer" : "Supplier"} added: ${String(data.name ?? "")}.`,
                );
              }}
            >
              {section === "products" && !!finishes.data?.length && <SectionFields finishes={finishes.data} value={aluminium} onChange={setAluminium} />}
              {section === "suppliers" && (
                <SupplierOffer
                  products={offerProducts.data && [...billableProducts(offerProducts.data), ...offerProducts.data.filter((p) => isAluminiumSection(p as Aluminium) && offer.productIds.includes(String(p.id)))]}
                  value={offer}
                  onChange={setOffer}
                  error={!can("products.view") ? "you don't have permission to view products." : offerProducts.error}
                />
              )}
            </Editor>
          )}
          {viewing && people && (
            <PartyView
              key={String(viewing.id)}
              kind={billKind}
              party={viewing}
              bills={bills.data ? ((bills.data as unknown as DetailBill[]).filter((bill) => (billKind === "sale" ? bill.customerId : bill.supplierId) === viewing.id)) : undefined}
              balance={balances.get(String(viewing.id))}
              close={() => setViewing(null)}
            />
          )}
          <Records
            rows={people ? rows.map((r) => ({ ...r, balance: partyBalanceCell(balances, r, showBalance) })) : rows.map((r) => ({ ...r, finish: finishes.data?.find((entry) => entry.id === r.finishId)?.name ?? null, ...(isAluminiumSection(r as Aluminium) ? { purchasePrice: null, sellingPrice: null, gstRate: null, fullLength: `${pieceLengthOf(r.pieceLengthFeet as string | null)} ft` } : {}) }))}
            keys={
              section === "products"
                ? [
                    "name",
                    "sku",
                    ...(rows.some((r) => r.finishId) ? ["finish", "section", "fullLength"] : []),
                    "unit",
                    "purchasePrice",
                    "sellingPrice",
                    "gstRate",
                    "hsnCode",
                    "minimumStock",
                    "status",
                  ]
                : ["name", "contactName", "phone", "email", "gstin", ...(showBalance ? ["balance"] : []), "status"]
            }
            titles={{ gstin: "GSTIN", gstRate: "GST %", hsnCode: "HSN", balance: "Balance" }}
            edit={can(`${section}.update`) ? setEditing : undefined}
            view={people ? setViewing : undefined}
          />
          <details className="panel">
            <summary>Inactive records</summary>
            <Inactive
              id={id}
              section={section}
              edit={can(`${section}.update`) ? setEditing : undefined}
              view={people ? setViewing : undefined}
              revision={revision}
            />
          </details>
        </>
      )}
      {["sales", "purchases"].includes(section) && (
        <>
          {can(`${section}.create`) && (
            <TransactionForm id={id} section={section} saved={refresh} />
          )}
          {can(`${section}.create`) && (
            <ImportPanel shopId={id} type={section as "sales" | "purchases"} done={(message) => { setRevision((v) => v + 1); setMessage(message); }} />
          )}
          {can(`${section}.create`) && (
            <ImportPanel shopId={id} type={section === "sales" ? "aluminium-sales" : "aluminium-purchases"} done={(message) => { setRevision((v) => v + 1); setMessage(message); }} />
          )}
          {viewing && (
            <BillView
              key={String(viewing.id)}
              shopId={id}
              kind={billKindOfSection}
              id={String(viewing.id)}
              close={() => setViewing(null)}
              paid={
                can(`${section}.payments`)
                  ? (message) => {
                      // The table's balance changes; the open details stay.
                      setRevision((v) => v + 1);
                      setMessage(message);
                    }
                  : undefined
              }
            />
          )}
          <Records
            rows={rows.map((r) => ({
              ...billRow(billKindOfSection, r as unknown as DetailBill),
              gstState: billGstLabel(section === "sales" ? "sale" : "purchase", r),
              returnSummary: returnSummary(r as unknown as Bill) || null,
              edited: editedSummary(r)?.title.replace(/^Edited · /, "") ?? null,
            }))}
            keys={[
              "documentNumber",
              "invoiceNumber",
              section === "sales" ? "saleDate" : "purchaseDate",
              "party",
              "total",
              "balance",
              "returnSummary",
              "gstState",
              "status",
              "edited",
            ]}
            titles={
              section === "sales"
                ? { documentNumber: "Invoice no.", invoiceNumber: "Reference", saleDate: "Date", party: "Customer", gstState: "Bill type", returnSummary: "Returns" }
                : { documentNumber: "Purchase no.", invoiceNumber: "Supplier invoice", purchaseDate: "Date", party: "Supplier", gstState: "GST", returnSummary: "Returns" }
            }
            edit={can(`${section}.update`) || mayEditItems ? setEditing : undefined}
            view={setViewing}
          />
          {editing && can(`${section}.update`) && (
            <Editor
              key={String(editing.id)}
              title={
                editing.documentNumber
                  ? `Edit ${String(editing.documentNumber)}`
                  : "Edit transaction details"
              }
              fields={[
                {
                  key: "invoiceNumber",
                  title: section === "sales" ? "Reference" : "Supplier invoice",
                },
                {
                  key: section === "sales" ? "saleDate" : "purchaseDate",
                  type: "date",
                  required: true,
                },
                field("note"),
              ]}
              initial={editingInitial}
              cancel={() => setEditing(null)}
              save={async (data) => {
                await shopApi(
                  id,
                  `/${section}/${encodeURIComponent(String(editing.id))}`,
                  {
                    method: "PATCH",
                    body: JSON.stringify(changedFields(data, editingInitial)),
                  },
                );
                refresh();
              }}
            />
          )}
          {editing && <BillEdited bill={editing} />}
          {editing && oldAluminium && (
            <p className="notice" role="note">
              {OLD_ALUMINIUM_BILL_MESSAGE}
            </p>
          )}
          {editing && mayEditItems && !oldAluminium && (
            <EditBillItems
              key={`items-${String(editing.id)}`}
              shopId={id}
              kind={section === "sales" ? "sale" : "purchase"}
              bill={editing}
              done={refresh}
            />
          )}
          {editing && <BillNotes kind={section === "sales" ? "sale" : "purchase"} bill={editing} />}
          {editing && !oldAluminium && can(`${section}.return`) && (
            <ReturnItems
              key={`return-${String(editing.id)}`}
              shopId={id}
              kind={section === "sales" ? "sale" : "purchase"}
              bill={editing}
              done={refresh}
            />
          )}
          {/* A bill with returns cannot be cancelled. */}
          {editing && !oldAluminium && editing.status === "COMPLETED" && !hasReturns(editing as unknown as Bill) && can(`${section}.cancel`) && (
            <CancelBill
              key={`cancel-${String(editing.id)}`}
              shopId={id}
              kind={section === "sales" ? "sale" : "purchase"}
              bill={editing}
              done={() => {
                setEditing(null);
                refresh();
              }}
            />
          )}
          {noteRows(section === "sales" ? "sale" : "purchase", rows as unknown as Bill[]).length > 0 && (
            <>
              <div className="section-heading">
                <div>
                  <h2>{noteName(section === "sales" ? "sale" : "purchase")}s</h2>
                  <p>
                    {section === "sales" ? "Items customers returned" : "Items sent back to suppliers"} · newest first
                  </p>
                </div>
              </div>
              <Records
                rows={noteRows(section === "sales" ? "sale" : "purchase", rows as unknown as Bill[])}
                keys={["documentNumber", "returnDate", "billNumber", "party", "total", "settlement", "reason"]}
                titles={{
                  documentNumber: "Note no.",
                  returnDate: "Date",
                  billNumber: section === "sales" ? "Against invoice" : "Against purchase",
                  party: section === "sales" ? "Customer" : "Supplier",
                  total: "Value",
                  settlement: "Settled as",
                }}
              />
            </>
          )}
        </>
      )}
      {section === "inventory" && (
        <>
          {can("inventory.adjust") && <StockForm key={revision} id={id} stock={rows} saved={refresh} />}
          <Records
            rows={rows.map((r) => ({ ...r, name: (r.product as Row)?.name, quantity: withUnit(r.quantity, knownProducts.find((p) => p.id === r.productId) ?? r.product) }))}
            keys={["name", "quantity", "updatedAt"]}
            titles={{ name: "Product", quantity: "In stock", updatedAt: "Last changed" }}
          />
          <Activity id={id} revision={revision} products={knownProducts} />
        </>
      )}

      {section === "settings" && result.data && !Array.isArray(result.data) && (
        <>
          <Editor
            key={revision}
            title="Shop details"
            fields={[
              field("name", true),
              { key: "email", type: "email" },
              { key: "phone", type: "tel" },
              field("address"),
              { key: "gstin", title: "GSTIN (leave blank if not registered)", type: "gstin", max: 20 },
              { key: "stateCode", title: "State (set from the GSTIN when registered)", choices: stateChoices },
              { key: "invoicePrefix", title: "Sales invoice prefix (e.g. INV)", max: 3 },
              { key: "purchasePrefix", title: "Purchase number prefix (e.g. PUR)", max: 3 },
            ]}
            initial={result.data}
            save={async (data) => {
              await api(businessPath, {
                method: "PATCH",
                body: JSON.stringify(data),
              });
              refresh();
            }}
          />
          {team && can("pricing.manage") && <Pricing id={id} />}
          {!isOwner && (
            <p className="muted" role="note">
              Backup & restore is available to the shop owner.
            </p>
          )}
        </>
      )}
    </>
  );
}

type Aluminium = { finishId?: string | null; section?: string | null };
/** "12.5 square foot": a stock quantity with its product's unit; an aluminium section's reads "7 pcs + 11 ft". */
const withUnit = (value: unknown, product: unknown) =>
  value == null
    ? null
    : isAluminiumSection(product as Aluminium)
      ? sectionQuantity(value as string, (product as Row).pieceLengthFeet as string | null)
      : `${quantity(value)} ${unitName((product as Row | undefined)?.unit ?? "PIECE")}`;
/** The people table's Balance cell; blank while the bills are still loading. */
function partyBalanceCell(balances: ReturnType<typeof partyBalances>, row: Row, loaded: boolean) {
  return loaded ? partyBalanceText(balances.get(String(row.id))) : null;
}

function useShopLoad<T>(id: string, path: string, revision = 0) {
  const [state, setState] = useState<{
    data?: T;
    error?: string;
    /** The member may not see this list: trying again will not help. */
    forbidden?: boolean;
    loading: boolean;
  }>({ loading: true });
  const [retry, setRetry] = useState(0);
  React.useEffect(() => {
    let current = true;
    // No path: nothing to load (the caller may not see this list).
    if (!path) {
      setState({ loading: false });
      return;
    }
    setState({ loading: true });
    shopApi<T>(id, path)
      .then((data) => {
        if (current) setState({ data, loading: false });
      })
      .catch((e: Error & { status?: number }) => {
        if (current) setState({ loading: false, error: e.message, forbidden: e.status === 403 });
      });
    return () => {
      current = false;
    };
  }, [id, path, revision, retry]);
  return { ...state, retry: () => setRetry((v) => v + 1) };
}
/** A load's status; a permission refusal is shown plainly, without a Try again that cannot help. */
function ShopNotice(load: { loading: boolean; error?: string; forbidden?: boolean; retry: () => void }) {
  if (load.forbidden)
    return (
      <p role="alert" className="error">
        {load.error}
      </p>
    );
  return <Notice {...load} />;
}
function Inactive({
  id,
  section,
  edit,
  view,
  revision,
}: {
  id: string;
  section: string;
  edit?: (r: Row) => void;
  view?: (r: Row) => void;
  revision: number;
}) {
  const result = useShopLoad<Row[]>(
    id,
    `/${section}?status=INACTIVE`,
    revision,
  );
  return (
    <>
      <Notice {...result} />
      <Records rows={(result.data || []).filter((row) => !isFinishStock(row as Aluminium))} keys={["name", "status"]} edit={edit} view={view} />
    </>
  );
}
function Activity({ id, revision, products }: { id: string; revision: number; products: Row[] }) {
  const result = useShopLoad<Row[]>(id, "/inventory/activity", revision);
  return (
    <>
      <h2>Recent stock movements</h2>
      <Notice {...result} />
      <Records
        rows={(result.data || []).map((r) => ({
          ...r,
          name: (r.product as Row)?.name,
          type: inventoryMovementLabel(String(r.type)),
          quantity: withUnit(r.quantity, products.find((p) => p.id === r.productId) ?? r.product),
          balanceAfter: withUnit(r.balanceAfter, products.find((p) => p.id === r.productId) ?? r.product),
          note: inventoryMovementNote(r.note as string | null) || null,
        }))}
        keys={["createdAt", "name", "type", "quantity", "balanceAfter", "note"]}
        titles={{ createdAt: "When", name: "Product", type: "Movement", balanceAfter: "Stock after" }}
      />
    </>
  );
}
function StockForm({ id, stock, saved }: { id: string; stock: Row[]; saved: (message: string) => void }) {
  const products = useShopLoad<Row[]>(id, "/products");
  const [mode, setMode] = useState("adjustments");
  // Aluminium always has a stock record: it is counted, not opened.
  const openable = (products.data ?? []).filter((p) => !p.finishId && !stock.some((s) => s.productId === p.id));
  return (
    <>
      <label>
        Stock action
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="adjustments">Adjust stock (count, add or remove)</option>
          <option value="opening-stock">
            Opening stock (once per product)
          </option>
        </select>
      </label>
      <Notice {...products} />
      {products.data && mode === "adjustments" && (
        <StockAdjustment shopId={id} products={products.data} stock={stock} saved={saved} />
      )}
      {products.data && mode === "opening-stock" && !openable.length && (
        <p className="muted">Every product already has its opening stock.</p>
      )}
      {products.data && mode === "opening-stock" && openable.length > 0 && (
        <RecordProductForm
          products={openable}
          fields={() => [field("quantity", true), field("note")]}
          title="Record opening stock"
          save={async (data) => {
            await shopApi(id, "/inventory/opening-stock", {
              method: "POST",
              body: JSON.stringify(data),
            });
            saved("Opening stock recorded.");
          }}
        />
      )}
    </>
  );
}
function RecordProductForm({
  products,
  fields,
  title,
  save,
  markStock = false,
  sectionsFrom,
}: {
  products: Row[];
  fields: (product: Row | undefined) => Field[];
  title: string;
  save: (data: Row) => Promise<void>;
  /** Mark products whose stock was never set up (a sale or purchase of them is refused). */
  markStock?: boolean;
  /** The catalogue to take a finish's sections from: its line then also asks which sections, and their full length. */
  sectionsFrom?: Row[];
}) {
  // Product names are visible in the selector; IDs are sent only to the API.
  const [productId, setProductId] = useState(String(products[0]?.id || ""));
  const [typed, setTyped] = useState<WeighedDraft>({});
  // The kg field is hidden while there are bundles; the one left afterwards gives it its weight back.
  const [oneKg, setOneKg] = useState("");
  const entry = useRef<HTMLDivElement>(null);
  if (!products.length) return <p>Add a product first.</p>;
  const chosen = products.find((p) => String(p.id) === productId);
  const finish = sectionsFrom && isFinishStock(chosen as Aluminium) ? chosen : undefined;
  return (
    <div className="product-entry" ref={entry}>
      <label>
        Product
        <select
          value={productId}
          onChange={(e) => {
            setProductId(e.target.value);
            setTyped({});
            setOneKg("");
          }}
        >
          {products.map((p) => (
            <option value={String(p.id)} key={String(p.id)}>
              {String(p.name)} · {String(p.sku)}
              {markStock && noStockSetUp(p) ? ` · ${NO_STOCK_MARK}` : ""}
            </option>
          ))}
        </select>
      </label>
      {(() => {
        const note = markStock ? noStockNote(products.find((p) => String(p.id) === productId) ?? {}) : "";
        return note ? <p className="muted">{note}</p> : null;
      })()}
      <Editor
        key={productId}
        title={title}
        fields={fields(products.find((p) => String(p.id) === productId)).filter((f) => !typed.bundles || f.key !== "quantity")}
        submitLabel={title === "Add line item" ? "Add item" : "Save stock"}
        initial={finish ? { quantity: oneKg, ...(Number(finish.purchasePrice ?? 0) > 0 ? { purchasePrice: String(Number(finish.purchasePrice)) } : {}) } : undefined}
        save={async (data) => {
          const problem = finish ? weighedError(finish as Aluminium, typed) : "";
          if (problem) throw new Error(problem);
          await save({ ...data, productId, ...(finish ? typed : {}), ...(finish && typed.bundles ? { quantity: bundleDraftsKg(typed.bundles) } : {}) });
        }}
      >
        {finish && sectionsFrom && (
          <BundleRows
            finish={String(finish.name)}
            choices={sectionsOfFinish(sectionsFrom as unknown as SectionProduct[], finish as Aluminium)}
            quantity={() => entry.current?.querySelector<HTMLInputElement>('input[name="quantity"]')?.value ?? ""}
            sections={typed.sections}
            bundles={typed.bundles}
            onChange={({ quantity, ...next }) => {
              setTyped(next);
              setOneKg(next.bundles ? "" : quantity);
            }}
          />
        )}
      </Editor>
    </div>
  );
}
function TransactionForm({
  id,
  section,
  saved,
}: {
  id: string;
  section: string;
  saved: (message?: string) => void;
}) {
  const sale = section === "sales";
  const products = useShopLoad<Row[]>(id, "/products");
  const people = useShopLoad<Row[]>(id, sale ? "/customers" : "/suppliers");
  const shop = useShopLoad<Row>(id, `/businesses/${encodeURIComponent(id)}`);
  const [person, setPerson] = useState("");
  // "Supplier charged GST", off by default on every new purchase.
  const [chargeGst, setChargeGst] = useState(false);
  const [lines, setLines] = useState<Row[]>([]);
  const [version, setVersion] = useState(0);
  // The shop's details only decide whether GST can be charged; without them the sale goes on without GST.
  const shopReady = shop.data ?? (shop.error ? {} : undefined);
  if (sale)
    return (
      <>
        <ShopNotice {...products} />
        <ShopNotice {...people} />
        {(products.forbidden || people.forbidden) && (
          <p className="muted">A sale needs the products and customers lists, so it can&apos;t be created from this account.</p>
        )}
        {!shop.forbidden && <Notice {...shop} />}
        {products.data && people.data && shopReady && (
          <SaleCreator
            id={id}
            products={products.data as unknown as SaleProduct[]}
            customers={people.data}
            shop={shopReady}
            saved={() => saved()}
            discarded={() => saved("Sale discarded. Check the Sales list below in case it was saved.")}
          />
        )}
      </>
    );
  const supplier = people.data?.find((p) => p.id === person);
  // Only what the chosen supplier sells: anything else is refused when saving.
  const choices: Row[] = purchaseChoices((products.data ?? []) as (Row & { id: string })[], supplier as never);
  return (
    <details className="panel">
      <summary>+ New {sale ? "sale" : "purchase"}</summary>
      <div className="disclosure-body">
        <ShopNotice {...products} />
        <ShopNotice {...people} />
        <label>
          {sale ? "Customer" : "Supplier"}
          <select
            value={person}
            required
            onChange={(e) => setPerson(e.target.value)}
          >
            <option value="">Select {sale ? "customer" : "supplier"}</option>
            {people.data?.map((p) => (
              <option key={String(p.id)} value={String(p.id)}>
                {String(p.name)}
              </option>
            ))}
          </select>
        </label>
        {products.data && supplier && !choices.length && (
          <p className="notice">
            {String(supplier.name)} has no active products on their list. Add some in Suppliers › Edit, under
            &quot;Products this supplier sells&quot;.
          </p>
        )}
        {products.data && (!supplier || choices.length > 0) && (
          <RecordProductForm
            key={`${version}-${person}`}
            products={choices}
            markStock
            sectionsFrom={products.data}
            title="Add line item"
            fields={(product) => [
              isFinishStock(product as Aluminium) ? { key: "quantity", title: "Total kg", required: true } : field("quantity", true),
              isFinishStock(product as Aluminium) ? { key: "purchasePrice", title: "Rate per kg (₹)", required: true } : field("purchasePrice", true),
            ]}
            save={async (data) => {
              if (
                !/^\d{1,9}(?:\.\d{1,3})?$/.test(String(data.quantity)) ||
                Number(data.quantity) <= 0 ||
                !/^\d{1,10}(?:\.\d{1,2})?$/.test(
                  String(data[sale ? "sellingPrice" : "purchasePrice"]),
                ) ||
                Number(data[sale ? "sellingPrice" : "purchasePrice"]) <= 0
              )
                throw new Error(
                  "Enter a positive quantity and price within the supported precision.",
                );
              if (lines.some((l) => l.productId === data.productId))
                throw new Error(
                  "This product is already included. Remove it before adding it again.",
                );
              setLines([...lines, data]);
              setVersion((v) => v + 1);
            }}
          />
        )}
        {lines.map((line, index) => {
          const product = products.data?.find((p) => p.id === line.productId);
          const offMenu = supplier && product && !choices.includes(product);
          const note = offMenu ? `Not on ${String(supplier.name)}'s product list: remove it or choose another supplier.` : product ? noStockNote(product) : "";
          return (
            <div className="transaction-line" key={String(line.productId)}>
              <div>
                {String(product?.name)} · {String(line.quantity)}
                {isFinishStock(product as Aluminium) ? " kg" : ""} × {String(line[sale ? "sellingPrice" : "purchasePrice"])}
                {(line as WeighedDraft).bundles && bundleTexts((line as WeighedDraft).bundles!).map((bundle) => (
                  <div key={bundle.title} className="line-bundle">
                    <strong>{bundle.title}</strong>
                    <ul className="line-sections">
                      {bundle.sections.map((text) => (
                        <li key={text}>{text}</li>
                      ))}
                    </ul>
                  </div>
                ))}
                {(line as WeighedDraft).sections && (
                  <ul className="line-sections">
                    {(line as WeighedDraft).sections!.map((row) => (
                      <li key={row.productId}>{sectionText(row)}</li>
                    ))}
                  </ul>
                )}
              </div>
              <button
                onClick={() => setLines(lines.filter((_, i) => i !== index))}
              >
                Remove
              </button>
              {note && <small className="error"> {note}</small>}
            </div>
          );
        })}
        <PurchaseGst
          lines={lines}
          products={products.data ?? []}
          chargeGst={chargeGst}
          setChargeGst={setChargeGst}
        />
        <Editor
          key={`transaction-${version}`}
          title="Transaction details"
          submitLabel={sale ? "Create sale" : "Create purchase"}
          fields={[
            {
              key: sale ? "saleDate" : "purchaseDate",
              required: true,
              type: "date",
            },
            field("invoiceNumber"),
            ...(sale
              ? [
                  field("paymentMethod", true, [
                    "CASH",
                    "UPI",
                    "CARD",
                    "BANK_TRANSFER",
                    "OTHER",
                  ]),
                ]
              : []),
            field("note"),
          ]}
          save={async (data) => {
            if (!person || !lines.length)
              throw new Error(
                "Select a customer or supplier and add at least one line item.",
              );
            await shopApi(id, `/${section}`, {
              method: "POST",
              body: JSON.stringify({
                ...data,
                [sale ? "customerId" : "supplierId"]: person,
                chargeGst,
                items: lines.map(({ sections, bundles, ...line }) => ({ ...line, ...weighedBody(products.data?.find((p) => p.id === line.productId) as Aluminium, { sections, bundles } as WeighedDraft) })),
              }),
            });
            setLines([]);
            setChargeGst(false);
            setVersion((v) => v + 1);
            saved();
          }}
        />
      </div>
    </details>
  );
}
/** The purchase's GST checkbox and its totals, computed as the API will. */
function PurchaseGst({
  lines,
  products,
  chargeGst,
  setChargeGst,
}: {
  lines: Row[];
  products: Row[];
  chargeGst: boolean;
  setChargeGst: (value: boolean) => void;
}) {
  const note = chargeGstSwitch("purchase", chargeGst, null).note;
  let totals: ReturnType<typeof saleTotals> | null = null;
  try {
    totals = saleTotals(
      lines.map((line) => ({
        product: (products.find((p) => p.id === line.productId) ??
          { id: String(line.productId), name: "", sellingPrice: "0" }) as unknown as SaleProduct,
        quantity: String(line.quantity),
        price: String(line.purchasePrice),
      })),
      {},
      chargeGst,
    );
  } catch {
    // Lines are validated when added; a stale product list shows no totals.
  }
  const money = (value: number) =>
    new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(value);
  return (
    <>
      <label className="checkbox charge-gst">
        <input
          type="checkbox"
          checked={chargeGst}
          aria-describedby="purchase-gst-note"
          onChange={(e) => setChargeGst(e.target.checked)}
        />
        <span>
          <strong>Supplier charged GST</strong>
          <small id="purchase-gst-note">{note}</small>
        </span>
      </label>
      {totals && lines.length > 0 && (
        <p className="muted">
          Subtotal {money(totals.subtotal)} · GST {money(totals.tax)} ·{" "}
          <strong>Total {money(totals.total)}</strong>
        </p>
      )}
    </>
  );
}
function Pricing({ id }: { id: string }) {
  const [revision, setRevision] = useState(0);
  const result = useLoad<Row>(
    `/businesses/${encodeURIComponent(id)}/pricing-access`,
    revision,
  );
  return (
    <>
      <Notice {...result} />
      {result.data && (
        <Editor
          key={revision}
          title="Member purchase-price access"
          fields={[
            {
              key: "visibility",
              title: "Members may view purchase prices",
              options: ["Allowed", "Hidden"],
            },
          ]}
          initial={{
            visibility: result.data.membersCanViewPurchasePrice
              ? "Allowed"
              : "Hidden",
          }}
          save={async (data) => {
            await api(`/businesses/${encodeURIComponent(id)}/pricing-access`, {
              method: "PATCH",
              body: JSON.stringify({
                membersCanViewPurchasePrice: data.visibility === "Allowed",
              }),
            });
            setRevision((v) => v + 1);
          }}
        />
      )}
    </>
  );
}
