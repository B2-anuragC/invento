import { offerCategories, offerSummary, toggled } from "./workspace-model";

// Inline: the shared stylesheet has no checkbox grid.
const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(14rem, 1fr))", gap: "0.25rem 1rem" } as const;

export type SupplierOfferValue = { categories: string[]; productIds: string[] };

/**
 * The categories and products a supplier sells, as checkboxes in the supplier
 * editor. A purchase from a supplier with a list may only include what is on
 * it; with no list every product is allowed.
 */
export function SupplierOffer({
  products,
  value,
  onChange,
  error,
}: {
  products?: { id?: unknown; name?: unknown; sku?: unknown; category?: unknown }[];
  value: SupplierOfferValue;
  onChange: (value: SupplierOfferValue) => void;
  /** Why the products could not be loaded; the list is then left as it is. */
  error?: string;
}) {
  if (error)
    return (
      <p className="muted">
        This supplier&apos;s product list can&apos;t be changed here: {error}
      </p>
    );
  if (!products) return <p className="muted">Loading products…</p>;
  const categories = offerCategories(products, value.categories);
  return (
    <fieldset className="panel supplier-offer">
      <legend>Products this supplier sells</legend>
      <p className="muted">{offerSummary(value)}</p>
      {categories.length > 0 && (
        <>
          <h4>Categories</h4>
          <div style={grid}>
            {categories.map((category) => (
              <label key={category} className="checkbox">
                <input
                  type="checkbox"
                  checked={value.categories.includes(category)}
                  onChange={(e) => onChange({ ...value, categories: toggled(value.categories, category, e.target.checked) })}
                />
                <span>{category}</span>
              </label>
            ))}
          </div>
        </>
      )}
      <h4>Products</h4>
      {!products.length && <p className="muted">No active products yet.</p>}
      <div style={grid}>
        {products.map((product) => {
          const id = String(product.id);
          const viaCategory = typeof product.category === "string" && value.categories.includes(product.category);
          return (
            <label key={id} className="checkbox">
              <input
                type="checkbox"
                checked={viaCategory || value.productIds.includes(id)}
                disabled={viaCategory}
                title={viaCategory ? "Included through its category" : undefined}
                onChange={(e) => onChange({ ...value, productIds: toggled(value.productIds, id, e.target.checked) })}
              />
              <span>
                {String(product.name)}
                {product.sku ? ` · ${String(product.sku)}` : ""}
                {viaCategory ? " (by category)" : ""}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
