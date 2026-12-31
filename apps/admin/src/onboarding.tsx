import { useRef, useState, type ReactNode } from "react";
import {
  canCreateShop,
  PASSWORD_RULE_HINT,
  registerError,
  newShopId,
  SHOP_NAME_MAX,
} from "@invento/shared";
import { createShop, register, type PanelAccess } from "./api";
import { BackupRestore } from "./backup-panel";
import { VerifyEmailBanner, VerifyEmailForm } from "./verify-email";

/** The two-column page shared by sign-in, create account and shop setup. */
export function AuthLayout({
  children,
  label = "PLATFORM",
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <main className="login">
      <section className="login-brand">
        <div className="brand">
          <span className="brand-icon" aria-hidden>
            i
          </span>{" "}
          invento
          <span className="brand-sub">{label}</span>
        </div>
        <h1>
          Your shop.
          <br />
          One clear view.
        </h1>
        <p>
          Stock, sales, purchases and payments in one place.
        </p>
      </section>
      <section className="login-form">{children}</section>
    </main>
  );
}

// Same fields, messages and order as the phone's Create account screen.
export function RegisterPage({
  onRegistered,
}: {
  onRegistered: (access: PanelAccess) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // After sign-up the server emails a code by itself: verify it here, or later.
  const [registered, setRegistered] = useState<{ access: PanelAccess; email: string } | null>(null);
  if (registered)
    return (
      <AuthLayout>
        <p className="eyebrow">VERIFY EMAIL</p>
        <h2>Check your email</h2>
        <p className="muted">
          Enter the 6-digit code we emailed you.
        </p>
        <VerifyEmailForm
          email={registered.email}
          codeSent
          onVerified={() => onRegistered(registered.access)}
          onSkip={() => onRegistered(registered.access)}
        />
      </AuthLayout>
    );
  return (
    <AuthLayout>
      <p className="eyebrow">CREATE ACCOUNT</p>
      <h2>Create your account</h2>
      <p className="muted">
        Set up your account first. You can add your shop next.
      </p>
      {/* Checked on submit, not by disabling the button, so autofill works. */}
      <form
        noValidate
        onChange={() => error && setError("")}
        onSubmit={async (e) => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          const input = {
            name: String(values.get("name") ?? ""),
            email: String(values.get("email") ?? ""),
            password: String(values.get("password") ?? ""),
          };
          const problem = registerError(input);
          if (problem) return setError(problem);
          setBusy(true);
          setError("");
          try {
            const access = await register(input);
            setRegistered({ access, email: input.email.trim() });
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <label>
          Your name
          <input name="name" autoComplete="name" maxLength={100} />
        </label>
        <label>
          Email address
          <input name="email" type="email" autoComplete="email" />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete="new-password"
            placeholder="Create a strong password"
            aria-describedby="password-hint"
          />
          <span id="password-hint" className="form-hint">
            {PASSWORD_RULE_HINT}
          </span>
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {busy ? "Creating account…" : "Create account"}
        </button>
      </form>
      <p className="form-switch">
        Already have an account? <a href="#/login">Sign in</a>
      </p>
    </AuthLayout>
  );
}

// Same as the phone's shop setup, without guest mode. With a shop already, it is
// only the place to restore a backup as a separate shop.
export function ShopSetupPage({
  shops,
  onCreated,
  onSignOut,
}: {
  shops: PanelAccess["shops"];
  onCreated: (shopId: string, access: PanelAccess) => void;
  onSignOut: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Made on the first try and kept for retries, so a lost answer cannot make a second shop.
  const shopId = useRef("");
  const ready = canCreateShop(name);
  return (
    <AuthLayout label="SHOP SETUP">
      <div className="setup-heading">
        <p className="eyebrow">YOUR SHOP</p>
        <button type="button" onClick={onSignOut}>
          Sign out
        </button>
      </div>
      <h2>{shops.length ? "Restore a backup" : "Set up your shop"}</h2>
      <p className="muted">
        {shops.length ? "Restore a backup below, or go back to your shop." : "Enter your shop name to start."}
      </p>
      <VerifyEmailBanner />
      {shops.length ? (
        <ul className="setup-shops" aria-label="Your shops">
          {shops.map((shop) => (
            <li key={shop.id}>
              <a href={`#/shops/${shop.id}`}>
                <span className="setup-initial" aria-hidden>
                  {shop.name.slice(0, 1).toUpperCase()}
                </span>
                <span>{shop.name}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
      <form
        noValidate
        aria-label="Set up your shop"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ready || busy) return;
          setBusy(true);
          setError("");
          try {
            shopId.current ||= newShopId(name);
            const created = await createShop({ name, slug: shopId.current });
            onCreated(created.shop.id, created.access);
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <label>
          Shop name
          <input
            name="name"
            value={name}
            maxLength={SHOP_NAME_MAX}
            placeholder="e.g. Shree Aluminium & Hardware"
            onChange={(e) => {
              setName(e.target.value);
              setError("");
            }}
          />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy || !ready}>
          {busy ? "Starting…" : "Start"}
        </button>
      </form>
      )}
      <BackupRestore target={{ kind: "new", onRestored: onCreated }} />
    </AuthLayout>
  );
}
