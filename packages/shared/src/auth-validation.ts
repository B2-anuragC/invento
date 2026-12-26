// Sign-in and registration form checks shared by the web panel and the mobile
// app. Checked when the user submits rather than by disabling the button:
// browser autofill fills the fields without notifying the app until the user
// interacts, so a button disabled on empty state would stay disabled over
// filled fields. Password strength is judged by the server.

export const PASSWORD_RULE_HINT = 'At least 8 characters, with uppercase and lowercase letters, a number, and a symbol.';
export const PASSWORD_RULE_MESSAGE = 'Use a stronger password: at least 8 characters, with uppercase and lowercase letters, a number, and a symbol.';
export const EMAIL_TAKEN_MESSAGE = 'An account with this email already exists.';
/** Forgot password with an email no account uses. Says so plainly (registration already tells which emails are taken). */
export const NO_ACCOUNT_FOR_EMAIL_MESSAGE = 'No Invento account uses this email. Check the spelling, or create an account.';
/** Shown once the reset code has been emailed. */
export const resetCodeSentNotice = (email: string) => `We sent a 6-digit code to ${email.trim()}. It works for 15 minutes. Check your spam folder too.`;

export function signInError(input: { email: string; password: string }): string {
  if (!input.email.trim()) return 'Enter your email address.';
  if (!input.password) return 'Enter your password.';
  return '';
}

export function registerError(input: { name: string; email: string; password: string }): string {
  if (input.name.trim().length < 2) return 'Enter your name (at least 2 characters).';
  if (!input.email.trim()) return 'Enter your email address.';
  if (!input.password) return 'Create a password.';
  return '';
}

/** Codes sent by email (verify the address, reset the password) are 6 digits. */
export const EMAIL_CODE_LENGTH = 6;

/** Keeps only digits, at most 6: for a code field that accepts pasted text like "123 456". */
export function cleanEmailCode(value: string): string {
  return value.replace(/\D/g, '').slice(0, EMAIL_CODE_LENGTH);
}

export function emailCodeError(code: string): string {
  return /^\d{6}$/.test(code.trim()) ? '' : 'Enter the 6-digit code from the email.';
}

export function forgotPasswordError(input: { email: string }): string {
  if (!input.email.trim()) return 'Enter the email address of your account.';
  return '';
}

export function resetPasswordError(input: { code: string; password: string; repeat: string }): string {
  const code = emailCodeError(input.code);
  if (code) return code;
  if (!input.password) return 'Choose a new password.';
  if (input.password !== input.repeat) return 'The two passwords are not the same.';
  return '';
}
