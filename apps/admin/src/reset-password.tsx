import { useState } from "react";
import {
  cleanEmailCode,
  forgotPasswordError,
  NO_ACCOUNT_FOR_EMAIL_MESSAGE,
  PASSWORD_RULE_HINT,
  resetCodeSentNotice,
  resetPasswordError,
} from "@invento/shared";
import { requestPasswordReset, resetPassword, type PanelAccess } from "./api";
import { AuthLayout } from "./onboarding";

/**
 * Forgotten password (#/reset-password): the email gets a 6-digit code, then
 * the code and a new password sign in. Same steps as the phone app.
 */
export function ResetPasswordPage({
  onSignedIn,
}: {
  onSignedIn: (access: PanelAccess) => void;
}) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const sendCode = async () => {
    const problem = forgotPasswordError({ email });
    if (problem) return setError(problem);
    setBusy(true);
    setError("");
    try {
      await requestPasswordReset(email);
      setStep("code");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout label="ACCOUNT">
      <p className="eyebrow">FORGOT PASSWORD</p>
      <h2>Reset your password</h2>
      {step === "email" ? (
        <>
          <p className="muted">
            Enter the email address of your account. We will email you a code.
          </p>
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void sendCode();
            }}
          >
            <label>
              Email address
              <input
                name="email"
                type="email"
                autoComplete="username"
                maxLength={254}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (error) setError("");
                }}
                autoFocus
              />
            </label>
            {error && (
              <p role="alert" className="error">
                {error}
                {error === NO_ACCOUNT_FOR_EMAIL_MESSAGE && (
                  <>
                    {" "}
                    <a href="#/register">Create an account</a>
                  </>
                )}
              </p>
            )}
            <button className="primary" disabled={busy}>
              {busy ? "Sending…" : "Send code"}
            </button>
          </form>
        </>
      ) : (
        <>
          <p className="success" role="status">
            {resetCodeSentNotice(email)}
          </p>
          <form
            noValidate
            onChange={() => error && setError("")}
            onSubmit={async (e) => {
              e.preventDefault();
              const values = new FormData(e.currentTarget);
              const password = String(values.get("password") ?? "");
              const repeat = String(values.get("repeat") ?? "");
              const problem = resetPasswordError({ code, password, repeat });
              if (problem) return setError(problem);
              setBusy(true);
              setError("");
              try {
                onSignedIn(await resetPassword(email, code, password));
              } catch (err) {
                setError((err as Error).message);
                setBusy(false);
              }
            }}
          >
            <input type="hidden" name="username" autoComplete="username" value={email} />
            <label>
              Code from the email
              <input
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6-digit code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(cleanEmailCode(e.target.value))}
                autoFocus
              />
            </label>
            <label>
              New password
              <input
                name="password"
                type="password"
                autoComplete="new-password"
                maxLength={200}
                aria-describedby="reset-password-hint"
              />
              <span id="reset-password-hint" className="form-hint">
                {PASSWORD_RULE_HINT}
              </span>
            </label>
            <label>
              Repeat new password
              <input name="repeat" type="password" autoComplete="new-password" maxLength={200} />
            </label>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              {busy ? "Saving…" : "Save password and sign in"}
            </button>
          </form>
          <p className="form-switch">
            No email?{" "}
            <a
              href="#/reset-password"
              onClick={(e) => {
                e.preventDefault();
                if (!busy) void sendCode();
              }}
            >
              Send a new code
            </a>{" "}
            ·{" "}
            <a
              href="#/reset-password"
              onClick={(e) => {
                e.preventDefault();
                setStep("email");
                setCode("");
                setError("");
              }}
            >
              Use another email
            </a>
          </p>
        </>
      )}
      <p className="form-switch">
        Remembered it? <a href="#/login">Sign in</a>
      </p>
    </AuthLayout>
  );
}
