import { useEffect, useState } from "react";
import { cleanEmailCode, emailCodeError } from "@invento/shared";
import { confirmEmailVerification, loadAccount, sendEmailVerification } from "./api";

/**
 * Proves the signed-in person owns their email with a 6-digit code. A shop
 * owner can only add an account to their team once its email is verified.
 * `codeSent`: a code is already on its way (sign-up sends one by itself).
 */
export function VerifyEmailForm({
  email,
  codeSent = false,
  onVerified,
  onSkip,
}: {
  email: string;
  codeSent?: boolean;
  onVerified: () => void;
  onSkip?: () => void;
}) {
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(codeSent);
  const [busy, setBusy] = useState<"" | "send" | "confirm">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(
    codeSent ? `We sent a 6-digit code to ${email}. Check your spam folder if it is not in your inbox.` : "",
  );
  async function send() {
    setBusy("send");
    setError("");
    try {
      const result = await sendEmailVerification();
      if (result.emailVerified) return onVerified();
      setSent(true);
      setNotice(`We sent a new 6-digit code to ${email}. Check your spam folder if it is not in your inbox.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy("");
    }
  }
  return (
    <form
      noValidate
      className="verify-email"
      onSubmit={async (e) => {
        e.preventDefault();
        const problem = emailCodeError(code);
        if (problem) return setError(problem);
        setBusy("confirm");
        setError("");
        try {
          await confirmEmailVerification(code);
          onVerified();
        } catch (err) {
          setError((err as Error).message);
          setBusy("");
        }
      }}
    >
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {sent ? (
        <label>
          Code from the email
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="6-digit code"
            maxLength={6}
            value={code}
            onChange={(e) => {
              setCode(cleanEmailCode(e.target.value));
              setError("");
            }}
          />
        </label>
      ) : null}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="actions">
        {sent && (
          <button className="primary" disabled={!!busy}>
            {busy === "confirm" ? "Checking…" : "Verify email"}
          </button>
        )}
        <button type="button" className={sent ? "" : "primary"} disabled={!!busy} onClick={() => void send()}>
          {busy === "send" ? "Sending…" : sent ? "Send a new code" : "Send code"}
        </button>
        {onSkip && (
          <button type="button" disabled={busy === "confirm"} onClick={onSkip}>
            Do this later
          </button>
        )}
      </div>
    </form>
  );
}

/**
 * Shown to a signed-in person whose email is not verified yet: until it is,
 * no shop owner can add them to a team. Nothing shows once it is verified.
 */
export function VerifyEmailBanner() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"hidden" | "closed" | "open" | "done">("hidden");
  useEffect(() => {
    let current = true;
    loadAccount()
      .then((account) => {
        if (!current || account.emailVerified) return;
        setEmail(account.email);
        setState("closed");
      })
      // Not knowing is no reason to nag: the banner stays hidden.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);
  if (state === "hidden") return null;
  if (state === "done")
    return (
      <section className="panel verify-email-banner" aria-label="Email verification">
        <p role="status" className="success">
          Your email is verified. Shop owners can now add you to their team.
        </p>
        <button type="button" onClick={() => setState("hidden")}>
          Close
        </button>
      </section>
    );
  return (
    <section className="panel verify-email-banner" aria-labelledby="verify-email-title">
      <h2 id="verify-email-title">Verify your email</h2>
      <p className="muted">
        {email} is not verified yet. A shop owner can only add you to their team after you verify it.
      </p>
      {state === "closed" ? (
        <div className="actions">
          <button type="button" className="primary" onClick={() => setState("open")}>
            Verify now
          </button>
          <button type="button" onClick={() => setState("hidden")}>
            Not now
          </button>
        </div>
      ) : (
        <VerifyEmailForm email={email} onVerified={() => setState("done")} onSkip={() => setState("closed")} />
      )}
    </section>
  );
}
