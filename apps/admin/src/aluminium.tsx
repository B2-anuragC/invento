import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  addSection,
  cleanAluminiumName,
  DEFAULT_ALUMINIUM_FINISHES,
  FINISH_NAME_MAX,
  finishNameError,
  finishRateError,
  finishSetup,
  newSectionError,
  SECTION_NAME_MAX,
  type AluminiumAccount,
  type AluminiumFinishChange,
  type AluminiumFinishRecord,
  type FinishDraft,
  type NewSection,
  type Permission,
} from "@invento/shared";
import { accountPeriod, accountRows, kgAndPieces } from "./aluminium-model";
import { api } from "./api";
import { money } from "./format";

type Product = { id: string; name: string; sku: string; status: string; finishId?: string | null; section?: string | null; usesFinishRate?: boolean };
type Call = <T>(path: string, method?: string, body?: unknown) => Promise<T>;
type Data = { finishes: AluminiumFinishRecord[]; products: Product[] };
const decimal = (value: string, digits: number) => new RegExp(`^\\d{0,10}(?:\\.\\d{0,${digits}})?$`).test(value);
const many = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : one.endsWith("sh") ? "es" : "s"}`;

/** Finishes with their rates, the sections in each, and the kg account of a period. */
export function AluminiumPanel({ shopId, permissions }: { shopId: string; permissions: Permission[] }) {
  const can = (permission: Permission) => permissions.includes(permission);
  const call: Call = (path, method = "GET", body) => api(path, { method, headers: { "X-Business-Id": shopId }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const mayRate = can("pricing.manage");
  const mayList = can("products.view");
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<Data | null>(null);
  const [account, setAccount] = useState<AluminiumAccount | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [period, setPeriod] = useState("month");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [form, setForm] = useState<"section" | "finish" | AluminiumFinishRecord | null>(null);
  const range = accountPeriod(period, custom);
  const query = range ? `from=${range.from}&to=${range.to}` : "";
  useEffect(() => {
    let current = true;
    // Finishes and products are only needed to change things; the account alone shows the stock.
    (async () => {
      const [finishes, active, inactive] = mayList
        ? await Promise.all([call<AluminiumFinishRecord[]>("/aluminium/finishes"), call<Product[]>("/products"), call<Product[]>("/products?status=INACTIVE")])
        : [[], [], []];
      if (current) setData({ finishes, products: [...active, ...inactive] });
    })().catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [shopId, revision, mayList]);
  useEffect(() => {
    if (!query) return;
    let current = true;
    setError("");
    call<AluminiumAccount>(`/aluminium/account?${query}`)
      .then((loaded) => current && setAccount(loaded))
      .catch((e: Error) => {
        if (!current) return;
        setAccount(null);
        setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [shopId, revision, query]);
  const saved = (text: string, close = true) => {
    if (close) setForm(null);
    setMessage(text);
    setRevision((value) => value + 1);
  };
  const open = (next: typeof form) => {
    setMessage("");
    setForm(next);
  };
  const active = data?.finishes.filter((finish) => finish.status === "ACTIVE") ?? [];
  const empty = !!data && mayList && !data.finishes.length;
  const total = account?.total;
  return (
    <>
      <div className="section-heading">
        <div>
          <h2>Aluminium</h2>
          <p>Kg and pieces of every section, with a separate account for each finish</p>
        </div>
        <div className="actions">
          {mayRate && !!data?.finishes.length && (
            <button type="button" onClick={() => open("finish")}>
              + Add finish
            </button>
          )}
          {can("products.create") && active.length > 0 && (
            <button type="button" className="primary" onClick={() => open("section")}>
              + Add section
            </button>
          )}
        </div>
      </div>
      {message && (
        <p className="success" role="status">
          {message}
        </p>
      )}
      {error && (
        <div role="alert" className="error">
          <p>{error}</p>
          <button type="button" onClick={() => { setError(""); setRevision((value) => value + 1); }}>
            Try again
          </button>
        </div>
      )}
      {!data && !error && <p className="muted">Loading…</p>}
      {empty && (mayRate ? <SetUp call={call} done={saved} /> : <p className="notice">Aluminium is not set up yet. Ask the shop owner to add the finishes and their rates per kg.</p>)}
      {form === "section" && data && <SectionForm call={call} finishes={active} products={data.products} mayOpen={can("inventory.adjust")} done={saved} cancel={() => setForm(null)} />}
      {form && form !== "section" && data && (
        <FinishForm
          key={form === "finish" ? "new" : form.id}
          call={call}
          finish={form === "finish" ? null : form}
          sections={form === "finish" ? [] : data.products.filter((product) => product.finishId === form.id && product.status === "ACTIVE")}
          done={saved}
          cancel={() => setForm(null)}
        />
      )}
      {!empty && total && (
        <div className="metrics">
          {[
            ["In stock now", kgAndPieces(total.stock)],
            ...(total.valueAtCost !== null ? [["Value at cost", money(total.valueAtCost)]] : []),
            ["Value at selling rate", money(total.valueAtSelling)],
          ].map(([title, value]) => (
            <article className="metric" key={title}>
              <p>{title}</p>
              <strong>{value}</strong>
            </article>
          ))}
        </div>
      )}
      {!empty && (
        <div className="shop-fields">
          <label>
            Kg account for
            <select value={period} onChange={(e) => setPeriod(e.target.value)}>
              <option value="today">Today</option>
              <option value="week">This week</option>
              <option value="month">This month</option>
              <option value="custom">Chosen dates</option>
            </select>
          </label>
          {period === "custom" && (
            <>
              <label>
                From
                <input type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
              </label>
              <label>
                To
                <input type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
              </label>
            </>
          )}
        </div>
      )}
      {!empty && !range && <p className="muted">Choose both dates to see the kg account.</p>}
      {!empty && range &&
        account?.finishes.map((finish) => {
          const record = data?.finishes.find((entry) => entry.id === finish.finishId);
          return (
            <section className="panel aluminium-account" key={finish.finishId}>
              <div className="section-heading">
                <div>
                  <h3>
                    {finish.name}
                    {finish.status !== "ACTIVE" && " (inactive)"} · {money(finish.sellingRate)} / kg
                  </h3>
                  <p>
                    In stock now: {kgAndPieces(finish.stock)}
                    {finish.valueAtCost !== null && ` · ${money(finish.valueAtCost)} at cost`} · {money(finish.valueAtSelling)} at selling rate
                  </p>
                </div>
                {mayRate && record && (
                  <button type="button" aria-label={`Change ${finish.name}`} onClick={() => open(record)}>
                    Change rate
                  </button>
                )}
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Section</th>
                      <th>Rate / kg</th>
                      <th>Opening</th>
                      <th>Bought</th>
                      <th>Sold</th>
                      <th>Added / corrected</th>
                      <th>Closing</th>
                      {finish.purchaseAmount !== null && <th>Purchases</th>}
                      {finish.saleAmount !== null && <th>Sales</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {accountRows(finish).map((row) => (
                      <tr key={row.id}>
                        <td>{row.heading ? <strong>{row.name}</strong> : row.name}</td>
                        <td>
                          {money(row.rate)}
                          {row.special && <small className="muted"> special</small>}
                        </td>
                        <td>{row.opening}</td>
                        <td>{row.bought}</td>
                        <td>{row.sold}</td>
                        <td>{row.adjusted}</td>
                        <td>{row.heading ? <strong>{row.closing}</strong> : row.closing}</td>
                        {row.purchaseAmount !== null && <td>{money(row.purchaseAmount)}</td>}
                        {row.saleAmount !== null && <td>{money(row.saleAmount)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      {!empty && !!account?.finishes.length && <p className="muted">Bought and sold are after returns. Amounts are before GST. Edit a section, or give it a special rate, in Products.</p>}
      {mayRate && data?.finishes.some((finish) => finish.status !== "ACTIVE") && (
        <p className="muted">
          Inactive finishes:{" "}
          {data.finishes
            .filter((finish) => finish.status !== "ACTIVE")
            .map((finish) => (
              <button type="button" key={finish.id} onClick={() => open(finish)}>
                {finish.name}
              </button>
            ))}
        </p>
      )}
    </>
  );
}

function FormPanel({ title, submit, busy, error, cancel, extra, onSubmit, children }: { title: string; submit: string; busy: boolean; error: string; cancel?: () => void; extra?: ReactNode; onSubmit: () => void; children: ReactNode }) {
  return (
    <form
      className="panel shop-form"
      aria-label={title}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (!busy) onSubmit();
      }}
    >
      <h2>{title}</h2>
      {children}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button className="primary" disabled={busy}>
          {busy ? "Saving…" : submit}
        </button>
        {extra}
        {cancel && (
          <button type="button" disabled={busy} onClick={cancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
function NumberField({ title, value, onChange, digits, placeholder }: { title: string; value: string; onChange: (value: string) => void; digits: number; placeholder?: string }) {
  return (
    <label>
      {title}
      <input inputMode={digits ? "decimal" : "numeric"} value={value} placeholder={placeholder} onChange={(e) => (digits ? decimal(e.target.value, digits) : /^\d{0,8}$/.test(e.target.value)) && onChange(e.target.value)} />
    </label>
  );
}

function SetUp({ call, done }: { call: Call; done: (message: string) => void }) {
  // The ids stay the same on a retry, so a finish is never added twice.
  const [drafts, setDrafts] = useState<FinishDraft[]>(() => DEFAULT_ALUMINIUM_FINISHES.map((name) => ({ id: crypto.randomUUID(), name, rate: "" })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <FormPanel
      title="Set up aluminium"
      submit="Set up finishes"
      busy={busy}
      error={error}
      onSubmit={async () => {
        const setup = finishSetup(drafts);
        if (setup.error) return setError(setup.error);
        setBusy(true);
        setError("");
        try {
          for (const finish of setup.finishes) await call("/aluminium/finishes", "POST", finish);
          done(`${many(setup.finishes.length, "finish")} set up. Add your first section next.`);
        } catch (e) {
          setError((e as Error).message);
          setBusy(false);
        }
      }}
    >
      <p className="muted">Enter the selling rate per kg of each finish, before GST. Leave one blank to add it later. Every section follows the rate of its finish, unless you give it a special rate.</p>
      <div className="shop-fields">
        {drafts.map((draft) => (
          <NumberField key={draft.id} title={`${draft.name} rate / kg (₹)`} digits={2} value={draft.rate} placeholder="e.g. 280" onChange={(rate) => { setError(""); setDrafts(drafts.map((entry) => (entry.id === draft.id ? { ...entry, rate } : entry))); }} />
        ))}
      </div>
    </FormPanel>
  );
}

function FinishForm({ call, finish, sections, done, cancel }: { call: Call; finish: AluminiumFinishRecord | null; sections: Product[]; done: (message: string) => void; cancel: () => void }) {
  const id = useRef(finish?.id ?? crypto.randomUUID());
  const [name, setName] = useState(finish?.name ?? "");
  const [rate, setRate] = useState(finish ? String(Number(finish.sellingRate)) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setError("");
    try {
      done(await work());
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const path = `/aluminium/finishes/${encodeURIComponent(id.current)}`;
  const active = finish?.status === "ACTIVE";
  const following = sections.filter((section) => section.usesFinishRate).length;
  return (
    <FormPanel
      title={finish ? `Change ${finish.name}` : "Add finish"}
      submit={finish ? "Save" : "Add finish"}
      busy={busy}
      error={error}
      cancel={cancel}
      extra={
        finish &&
        (!active || !sections.length) && (
          <button type="button" disabled={busy} onClick={() => void run(async () => { await call(path, "PATCH", { status: active ? "INACTIVE" : "ACTIVE" }); return `${finish.name} is now ${active ? "inactive" : "active"}.`; })}>
            {active ? "Deactivate" : "Reactivate"}
          </button>
        )
      }
      onSubmit={() => {
        const problem = finishNameError(name) || finishRateError(rate);
        if (problem) return setError(problem);
        const label = cleanAluminiumName(name);
        void run(async () => {
          if (!finish) {
            await call("/aluminium/finishes", "POST", { id: id.current, name: label, sellingRate: rate.trim() });
            return `${label} added.`;
          }
          const { repriced } = await call<AluminiumFinishChange>(path, "PATCH", { ...(label === finish.name ? {} : { name: label }), ...(Number(rate) === Number(finish.sellingRate) ? {} : { sellingRate: rate.trim() }) });
          return `${label} saved.${repriced.length ? ` ${many(repriced.length, "section")} now at ${money(rate)} / kg.` : ""}`;
        });
      }}
    >
      <div className="shop-fields">
        <label>
          Finish name
          <input value={name} maxLength={FINISH_NAME_MAX} placeholder="e.g. Brown" onChange={(e) => { setName(e.target.value); setError(""); }} />
        </label>
        <NumberField title="Selling rate / kg, before GST (₹)" digits={2} value={rate} onChange={(value) => { setRate(value); setError(""); }} />
      </div>
      {finish && <p className="muted">{following ? `${many(following, "section")} will use the new rate. ` : ""}Sections with a special rate and saved bills do not change.</p>}
    </FormPanel>
  );
}

function SectionForm({ call, finishes, products, mayOpen, done, cancel }: { call: Call; finishes: AluminiumFinishRecord[]; products: Product[]; mayOpen: boolean; done: (message: string, close?: boolean) => void; cancel: () => void }) {
  const [form, setForm] = useState<NewSection>({ section: "", finishes: {}, purchasePrice: "", gstRate: "18", hsnCode: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = (next: Partial<NewSection>) => {
    setForm((current) => ({ ...current, ...next }));
    setError("");
  };
  return (
    <FormPanel
      title="Add section"
      submit="Add section"
      busy={busy}
      error={error}
      cancel={cancel}
      onSubmit={async () => {
        const problem = newSectionError(form, finishes, products);
        if (problem) return setError(problem);
        setBusy(true);
        setError("");
        const result = await addSection(form, finishes, products, {
          create: (product) => call<Product>("/products", "POST", product),
          open: mayOpen ? (productId, quantity, pieceCount) => call("/inventory/opening-stock", "POST", { productId, quantity, pieceCount }) : undefined,
        });
        const added = result.added.length ? `Added ${result.added.map((product) => product.name).join(", ")}.` : "";
        const text = [added, ...result.problems].filter(Boolean).join(" ");
        // A finish that was not added stays ticked, so submitting again retries only that one.
        const left = Object.fromEntries(Object.entries(form.finishes).filter(([id]) => !result.addedFinishIds.includes(id)));
        if (!Object.keys(left).length) return done(text);
        setForm((current) => ({ ...current, finishes: left }));
        setError(result.problems.join(" "));
        setBusy(false);
        if (added) done(added, false);
      }}
    >
      <div className="shop-fields">
        <label>
          Section name
          <input value={form.section} maxLength={SECTION_NAME_MAX} placeholder="e.g. 3 Track Top" onChange={(e) => change({ section: e.target.value })} />
        </label>
        <NumberField title="Purchase price / kg, before GST (₹)" digits={2} value={form.purchasePrice} placeholder="0.00" onChange={(purchasePrice) => change({ purchasePrice })} />
        <NumberField title="GST rate (%)" digits={2} value={form.gstRate} onChange={(gstRate) => change({ gstRate })} />
        <label>
          HSN code (optional)
          <input inputMode="numeric" value={form.hsnCode} maxLength={10} placeholder="e.g. 7604" onChange={(e) => change({ hsnCode: e.target.value })} />
        </label>
      </div>
      <h3>Finishes you stock it in</h3>
      {finishes.map((finish) => {
        const opening = form.finishes[finish.id];
        const set = (value?: { kg: string; pieces: string }) => {
          const next = { ...form.finishes };
          if (value) next[finish.id] = value;
          else delete next[finish.id];
          change({ finishes: next });
        };
        return (
          <div key={finish.id}>
            <label className="checkbox">
              <input type="checkbox" checked={!!opening} onChange={(e) => set(e.target.checked ? { kg: "", pieces: "" } : undefined)} />
              <span>
                {finish.name} · {money(finish.sellingRate)} / kg
              </span>
            </label>
            {opening && mayOpen && (
              <div className="shop-fields">
                <NumberField title={`${finish.name}: opening kg`} digits={3} value={opening.kg} placeholder="0" onChange={(kg) => set({ ...opening, kg })} />
                <NumberField title={`${finish.name}: opening pieces`} digits={0} value={opening.pieces} placeholder="0" onChange={(pieces) => set({ ...opening, pieces })} />
              </div>
            )}
          </div>
        );
      })}
      <p className="muted">Each finish gets its own stock and follows its finish rate.</p>
    </FormPanel>
  );
}

export type SectionChoice = { finishId: string; section: string; usesFinishRate: boolean };
/** The aluminium fields of a product's form: its finish, section and whether it follows the finish's rate. */
export function SectionFields({ finishes, value, onChange }: { finishes: AluminiumFinishRecord[]; value: SectionChoice; onChange: (value: SectionChoice) => void }) {
  const finish = finishes.find((entry) => entry.id === value.finishId);
  return (
    <>
      <div className="shop-fields">
        <label>
          Aluminium finish
          <select value={value.finishId} onChange={(e) => onChange({ ...value, finishId: e.target.value })}>
            <option value="">Not aluminium</option>
            {finishes
              .filter((entry) => entry.status === "ACTIVE" || entry.id === value.finishId)
              .map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
          </select>
        </label>
        {value.finishId && (
          <>
            <label>
              Section *
              <input value={value.section} maxLength={SECTION_NAME_MAX} placeholder="e.g. 3 Track Top" onChange={(e) => onChange({ ...value, section: e.target.value })} />
            </label>
            <label>
              Selling rate
              <select value={value.usesFinishRate ? "finish" : "special"} onChange={(e) => onChange({ ...value, usesFinishRate: e.target.value === "finish" })}>
                <option value="finish">
                  {finish?.name ?? "Finish"} rate{finish ? ` · ${money(finish.sellingRate)} / kg` : ""}
                </option>
                <option value="special">Special rate (the selling price above)</option>
              </select>
            </label>
          </>
        )}
      </div>
      {value.finishId && <p className="muted">Stocked in kg and pieces. It is sold by kg only.</p>}
    </>
  );
}
