/**
 * Keyset paging for lists ordered by a date (newest first) and then id.
 * `before` is the last id of the previous page; an unknown id gives an empty page.
 */
export function pageAfter<Field extends string>(field: Field, cursor: ({ id: string } & Record<Field, Date>) | null | undefined) {
  if (!cursor) return {};
  // AND keeps this apart from any OR the caller's search filter adds.
  return { AND: [{ OR: [{ [field]: { lt: cursor[field] } }, { [field]: cursor[field], id: { lt: cursor.id } }] }] };
}
