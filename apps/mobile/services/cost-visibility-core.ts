// Purchase prices on this phone. Whatever a person's role allows, a phone shows
// purchase costs only after someone switches them on here, which asks for the
// phone's own lock (fingerprint, face, PIN or pattern) when it has one. The switch belongs to the
// phone: it is not sent to the server and other phones keep their own.

/** What a hidden cost shows as. */
export const HIDDEN_COST = '--';

export const COST_PERMISSION = 'pricing.view';

/** A person's permissions as this phone applies them. */
export function permissionsOnDevice<P extends string>(permissions: readonly P[], costsShown: boolean): P[] {
  return costsShown ? [...permissions] : permissions.filter((permission) => permission !== COST_PERMISSION);
}

type Costed = { purchaseAmount: string | null; valueAtCost: string | null };
/** The kg account as the server sent it, without its money at cost. */
export function accountWithoutCosts<S extends Costed, F extends Costed & { sections: S[] }, A extends { finishes: F[]; total: Costed }>(account: A): A {
  const hide = <T extends Costed>(figures: T): T => ({ ...figures, purchaseAmount: null, valueAtCost: null });
  return { ...account, total: hide(account.total), finishes: account.finishes.map((finish) => ({ ...hide(finish), sections: finish.sections.map(hide) })) };
}

/** What the phone answers when it has no lock to ask for: there is nothing to confirm, so the switch just works. */
export const noLockSet = (error: string) => error === 'not_enrolled' || error === 'passcode_not_set';
export const UNLOCK_FAILED_MESSAGE = 'The phone could not confirm it is you. Purchase prices stay hidden.';

/** What to tell the person when the phone's lock did not confirm them. Nothing when they cancelled. */
export function unlockFailureMessage(error: string): string | null {
  if (['user_cancel', 'system_cancel', 'app_cancel'].includes(error)) return null;
  if (error === 'lockout') return 'Too many tries. Unlock the phone once, then try again.';
  return UNLOCK_FAILED_MESSAGE;
}
