// What the backup panel does after a restore fails. Kept free of React so the
// rules can be tested on their own.

/** The server's refusal to restore into a shop that has records of its own. */
export const SHOP_HAS_DATA_PATTERN = /already has data/i;

export type RestoreFailure = {
  message: string;
  /** The upload is gone (expired or unknown): the same file must be chosen and uploaded again. */
  chooseAgain: boolean;
  /** The shop is not empty: offer to restore as a new shop instead. */
  shopHasData: boolean;
};

export function restoreFailure(error: { message: string; status?: number }): RestoreFailure {
  const expired = error.status === 404 || /expired|choose the backup file again/i.test(error.message);
  const shopHasData = SHOP_HAS_DATA_PATTERN.test(error.message);
  return { message: error.message, chooseAgain: expired, shopHasData };
}
