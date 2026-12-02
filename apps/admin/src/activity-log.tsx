import React, { useEffect, useId, useState } from "react";
import { ACTIVITY_TYPES } from "@invento/shared";
import { api } from "./api";
import { activityPath, activityRow, mergePages, type ActivityFilters, type ActivityItem, type ActivityPage } from "./activity-model.ts";

/** The shop's Activity tab: who did what, newest first (needs audit.view). */
export function ShopActivity({ id }: { id: string }) {
  const typeId = useId();
  const personId = useId();
  const [filters, setFilters] = useState<ActivityFilters>({ type: "", actorId: "" });
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [actors, setActors] = useState<NonNullable<ActivityPage["actors"]>>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<{ loading: boolean; error?: string }>({ loading: true });

  const load = (from?: string) => {
    setState({ loading: true });
    return api<ActivityPage>(activityPath(filters, from), { headers: { "X-Business-Id": id } })
      .then((page) => {
        setItems((shown) => (from ? mergePages(shown, page.items) : page.items));
        setCursor(page.nextCursor);
        // The person list comes with the first page; keep it while a filter is applied.
        if (page.actors && !filters.actorId) setActors(page.actors);
        setState({ loading: false });
      })
      .catch((error: Error) => setState({ loading: false, error: error.message }));
  };
  useEffect(() => {
    void load();
    // A filter change starts again from the newest line.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, filters.type, filters.actorId]);

  const rows = items.map(activityRow);
  return (
    <>
      <div className="section-heading">
        <div>
          <h2>Activity</h2>
          <p>Who did what in this shop: sales, purchases, products, stock, contacts and settings. Newest first.</p>
        </div>
      </div>
      <section className="panel">
        <div className="table-tools activity-filters">
          <label htmlFor={typeId}>Type</label>
          <select id={typeId} value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value })}>
            <option value="">All activity</option>
            {ACTIVITY_TYPES.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
          <label htmlFor={personId}>Person</label>
          <select id={personId} value={filters.actorId} onChange={(e) => setFilters({ ...filters, actorId: e.target.value })}>
            <option value="">Everyone</option>
            {actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        {state.error && (
          <p role="alert" className="error">
            {state.error}{" "}
            <button type="button" onClick={() => void load()}>
              Try again
            </button>
          </p>
        )}
        {rows.length > 0 && (
          <div className="table-scroll">
            <table className="activity-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>Action</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="nowrap">{row.when}</td>
                    <td>{row.who}</td>
                    <td className="nowrap">{row.action}</td>
                    <td>{row.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!state.loading && !state.error && !rows.length && (
          <p className="notice">{filters.type || filters.actorId ? "No activity matches these filters." : "No activity yet."}</p>
        )}
        <footer className="pagination" aria-live="polite">
          {state.loading ? (
            <span role="status">Loading activity…</span>
          ) : (
            rows.length > 0 && <span role="status">Showing {rows.length === 1 ? "1 action" : `${rows.length} actions`}</span>
          )}
          {cursor && !state.loading && (
            <button type="button" onClick={() => void load(cursor)}>
              Load more
            </button>
          )}
        </footer>
      </section>
    </>
  );
}
