import { BUNDLES_MAX, feetText, pieceLengthOf } from "@invento/shared";
import { bundleDraftsKg, sectionDraft, sectionShortage, type BundleDraft, type SectionDraft, type SectionProduct, type WeighedDraft } from "./aluminium-model";

/**
 * The sections under a finish's line: each only named, with pieces and/or cut
 * feet (and, on a purchase, its full length). No weight or amount of their own.
 */
export function SectionRows({
  finish,
  choices,
  rows,
  onChange,
  withLength = false,
  disabled = false,
  stock,
  held,
  takes = 1,
}: {
  /** The line's name, for the labels read aloud. */
  finish: string;
  /** Active sections of the finish. */
  choices: SectionProduct[];
  rows: SectionDraft[];
  onChange: (rows: SectionDraft[]) => void;
  withLength?: boolean;
  disabled?: boolean;
  /** Feet in stock by section, when the person may see stock. */
  stock?: ReadonlyMap<string, number>;
  /** Feet the saved bill already moved, by section. */
  held?: ReadonlyMap<string, number>;
  /** 1 on a sale, -1 on a purchase (which only takes stock out when it is edited down). */
  takes?: 1 | -1;
}) {
  const left = choices.filter((choice) => !rows.some((row) => row.productId === choice.id));
  const edit = (productId: string, patch: Partial<SectionDraft>) => onChange(rows.map((row) => (row.productId === productId ? { ...row, ...patch } : row)));
  return (
    <div className="section-rows" role="group" aria-label={`Sections of ${finish}`}>
      {rows.map((row) => {
        const section = choices.find((choice) => choice.id === row.productId);
        const short = sectionShortage(row, section, stock && (stock.get(row.productId) ?? 0), held?.get(row.productId), takes);
        return (
          <div className={`section-row${withLength ? " with-length" : ""}`} key={row.productId}>
            <div>
              <strong>{row.name}</strong>
              {!withLength && <small className="muted">1 pc = {row.lengthFeet || feetText(pieceLengthOf(section?.pieceLengthFeet))} ft</small>}
              {short && <small className="warning-text">{short}</small>}
            </div>
            <label>
              Pieces
              <input aria-label={`Pieces of ${row.name}`} inputMode="numeric" value={row.pieces} disabled={disabled} placeholder="0" onChange={(e) => /^\d{0,8}$/.test(e.target.value) && edit(row.productId, { pieces: e.target.value })} />
            </label>
            <label>
              Cut feet
              <input aria-label={`Cut feet of ${row.name}`} inputMode="decimal" value={row.feet} disabled={disabled} placeholder="0" onChange={(e) => /^\d{0,6}(?:\.\d{0,2})?$/.test(e.target.value) && edit(row.productId, { feet: e.target.value })} />
            </label>
            {withLength && (
              <label>
                1 pc is (ft)
                <input aria-label={`Full length of ${row.name} in feet`} inputMode="decimal" value={row.lengthFeet} disabled={disabled} placeholder={feetText(pieceLengthOf(section?.pieceLengthFeet))} onChange={(e) => /^\d{0,3}(?:\.\d{0,2})?$/.test(e.target.value) && edit(row.productId, { lengthFeet: e.target.value })} />
              </label>
            )}
            <button type="button" aria-label={`Remove section ${row.name}`} disabled={disabled} onClick={() => onChange(rows.filter((entry) => entry.productId !== row.productId))}>
              Remove
            </button>
          </div>
        );
      })}
      {left.length > 0 ? (
        <select
          aria-label={`Add a section to ${finish}`}
          value=""
          disabled={disabled}
          onChange={(e) => {
            const choice = left.find((entry) => entry.id === e.target.value);
            if (choice) onChange([...rows, sectionDraft(choice, withLength)]);
          }}
        >
          <option value="">+ Add section…</option>
          {left.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.section || choice.name}
            </option>
          ))}
        </select>
      ) : (
        !choices.length && !rows.length && <small className="error">This finish has no sections yet. Add them on the Aluminium page.</small>
      )}
    </div>
  );
}

/**
 * What an aluminium purchase line is made of: its sections, or, once a second
 * bundle is added, each bundle with its own weight and sections. The line's kg
 * is then the bundles' total.
 */
export function BundleRows({
  finish,
  choices,
  quantity,
  sections,
  bundles,
  onChange,
  disabled = false,
  stock,
  held,
}: {
  finish: string;
  choices: SectionProduct[];
  /** The kg typed for the line, which becomes the first bundle's. */
  quantity: () => string;
  onChange: (next: WeighedDraft & { quantity: string }) => void;
  disabled?: boolean;
  stock?: ReadonlyMap<string, number>;
  held?: ReadonlyMap<string, number>;
} & WeighedDraft) {
  const update = (next: BundleDraft[]) =>
    onChange(next.length > 1 ? { quantity: bundleDraftsKg(next), bundles: next, sections: undefined } : { quantity: next[0].kg, sections: next[0].sections, bundles: undefined });
  const add = (
    <button
      type="button"
      disabled={disabled || (bundles?.length ?? 0) >= BUNDLES_MAX}
      onClick={() => update([...(bundles ?? [{ kg: quantity(), sections: sections ?? [] }]), { kg: "", sections: [] }])}
    >
      + Add bundle
    </button>
  );
  if (!bundles)
    return (
      <div className="bundle-rows">
        <SectionRows finish={finish} choices={choices} rows={sections ?? []} withLength disabled={disabled} stock={stock} held={held} takes={-1} onChange={(rows) => onChange({ quantity: quantity(), sections: rows, bundles: undefined })} />
        {add} <small className="muted">Came in more than one bundle? Add each with its own weight.</small>
      </div>
    );
  const edit = (index: number, patch: Partial<BundleDraft>) => update(bundles.map((bundle, i) => (i === index ? { ...bundle, ...patch } : bundle)));
  return (
    <div className="bundle-rows">
      {bundles.map((bundle, index) => (
        <div className="bundle" role="group" aria-label={`Bundle ${index + 1} of ${finish}`} key={index}>
          <div className="bundle-head">
            <strong>Bundle {index + 1}</strong>
            <label>
              Weight (kg)
              <input aria-label={`Weight of bundle ${index + 1} in kg`} inputMode="decimal" value={bundle.kg} disabled={disabled} onChange={(e) => /^\d{0,9}(?:\.\d{0,3})?$/.test(e.target.value) && edit(index, { kg: e.target.value })} />
            </label>
            <button type="button" aria-label={`Remove bundle ${index + 1}`} disabled={disabled} onClick={() => update(bundles.filter((_, i) => i !== index))}>
              Remove bundle
            </button>
          </div>
          <SectionRows finish={`bundle ${index + 1} of ${finish}`} choices={choices} rows={bundle.sections} withLength disabled={disabled} onChange={(rows) => edit(index, { sections: rows })} />
        </div>
      ))}
      {add} <strong>Total {bundleDraftsKg(bundles) || 0} kg</strong>
    </div>
  );
}
