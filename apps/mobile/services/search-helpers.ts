// Small helpers shared by the search boxes and long lists on phone screens.

/** Digits only, without an Indian +91 / 0 prefix on a 10-digit mobile number. */
export function normalizePhone(value: string | null | undefined): string {
  let digits = (value ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

/**
 * Whether a typed search matches a contact's text (name, contact person) or phone.
 * "98765 43210", "+91 98765-43210" and "098765 43210" all find "9876543210".
 */
export function matchesContactSearch(query: string, text: string, phone?: string | null): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  if (`${text} ${phone ?? ''}`.toLowerCase().includes(trimmed)) return true;
  // Only treat the search as a phone number when it is mostly digits.
  if (!/^[\d\s+()-]+$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 3 || !phone) return false;
  // A partly typed number may still carry its +91 or leading 0.
  const queryDigits = trimmed.startsWith('+91') ? digits.slice(2) : trimmed.startsWith('0') ? digits.replace(/^0+/, '') : normalizePhone(digits);
  return (queryDigits.length > 0 && normalizePhone(phone).includes(queryDigits)) || phone.replace(/\D/g, '').includes(digits);
}

/** id → position, so sorting by "recently used" is O(1) per comparison instead of indexOf. */
export function rankMap(ids: readonly string[]): Map<string, number> {
  const ranks = new Map<string, number>();
  ids.forEach((id, index) => { if (!ranks.has(id)) ranks.set(id, index); });
  return ranks;
}

/** At most `limit` items for a dropdown inside a form, and whether more were left out. */
export function capResults<T>(items: readonly T[], limit = 50): { shown: T[]; hidden: number } {
  return items.length > limit ? { shown: items.slice(0, limit), hidden: items.length - limit } : { shown: [...items], hidden: 0 };
}

/** The hint under a capped dropdown. */
export function moreResultsHint(hidden: number): string {
  return `${hidden} more ${hidden === 1 ? 'match' : 'matches'}. Type more to narrow the list.`;
}

/**
 * Keeps a typed decimal valid instead of rewriting it: a comma is not a decimal
 * point (so "1,000" is rejected, not turned into "1.000"). Returns the accepted
 * text, or null when the new text is not a decimal with at most `decimals` places.
 */
export function acceptDecimalInput(value: string, decimals = 3): string | null {
  const text = value.replace(/\s/g, '');
  if (text === '') return '';
  const pattern = decimals > 0 ? new RegExp(`^\\d*(?:\\.\\d{0,${decimals}})?$`) : /^\d*$/;
  return pattern.test(text) ? text : null;
}
