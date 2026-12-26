// Pure helpers for the virtualized list screens: how many columns a grid gets,
// grid rows built from items, and day headings placed between bills.

export type ListingViewMode = 'list' | 'grid';

/** Columns for the list/grid switch: one in list view or on a very narrow screen, else two or three. */
export function listingColumns(view: ListingViewMode, width: number, maxColumns: 2 | 3 = 3): number {
  if (view === 'list' || width < 300) return 1;
  return Math.min(maxColumns, width >= 580 ? 3 : 2);
}

/** Card width for `columns` cards with a 12 px gap. Rounded down so sub-pixel widths never wrap a row. */
export function listingCardWidth(width: number, columns: number, gap = 12): number | undefined {
  return width ? Math.floor((width - (columns - 1) * gap) / columns) : undefined;
}

/** Items split into rows of `columns`, so a grid can be one virtualized row per line. */
export function chunkRows<T>(items: readonly T[], columns: number): T[][] {
  const size = Math.max(1, Math.floor(columns));
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += size) rows.push(items.slice(index, index + size));
  return rows;
}

export type DayEntry<T> = { type: 'day'; key: string; day: string } | { type: 'item'; key: string; item: T };

/**
 * A flat list with a heading entry before the first item of each day. `items`
 * must already be sorted by day; `dayOf` gives the day key and `keyOf` a stable key.
 */
export function withDayHeadings<T>(items: readonly T[], dayOf: (item: T) => string, keyOf: (item: T) => string): DayEntry<T>[] {
  const entries: DayEntry<T>[] = [];
  let lastDay: string | null = null;
  for (const item of items) {
    const day = dayOf(item);
    if (day !== lastDay) { entries.push({ type: 'day', key: `day:${day}`, day }); lastDay = day; }
    entries.push({ type: 'item', key: keyOf(item), item });
  }
  return entries;
}
