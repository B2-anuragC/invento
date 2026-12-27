/**
 * Adding a member whose email is not verified is refused; say what unblocks
 * it, since the owner cannot verify it for them. Other messages stay as they are.
 */
export function addMemberError(message: string): string {
  if (!/verify their email/i.test(message)) return message;
  return `${message} Ask them to sign in to Invento and verify their email, then try again.`;
}
