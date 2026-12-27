import { useEffect, useState } from "react";
import { deleteAccountWithPassword } from "./api";
import { AuthLayout } from "./onboarding";

/**
 * The account deletion page Google Play links to (#/delete-account): anyone
 * can delete their Invento account here without the app, with their email
 * and password. It says exactly what is deleted and what is kept.
 */
export function DeleteAccountPage() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ name: string; outcome: "deleted" | "left" }[] | null>(null);
  useEffect(() => { document.title = "Delete your account · Invento"; }, []);

  if (done)
    return (
      <AuthLayout label="ACCOUNT">
        <h2>Your account is deleted</h2>
        <p className="muted">Your name, email, phone and password were erased and you were signed out everywhere.</p>
        {done.length ? (
          <ul>
            {done.map((shop) => (
              <li key={shop.name}>{shop.name}: {shop.outcome === "deleted" ? "deleted with all its data" : "you left the team; the shop stays with its other members"}</li>
            ))}
          </ul>
        ) : null}
      </AuthLayout>
    );

  return (
    <AuthLayout label="ACCOUNT">
      <p className="eyebrow">INVENTO ACCOUNT</p>
      <h2>Delete your account</h2>
      <ul className="muted">
        <li>Your name, email, phone and password are erased, and you are signed out on every device.</li>
        <li>A shop where you are the only member is deleted with all its products, customers, suppliers, stock, bills and payments.</li>
        <li>In a shop shared with others you leave the team; the shop and its bills stay with them. If you are its only owner, make someone else the owner first, in the app or on this website (open the shop's “Team and roles” tab and change their role to Owner).</li>
        <li>Photos you saved to Google Drive stay in your own Drive; delete the "Invento" folder there if you want them gone.</li>
      </ul>
      <p className="muted"><strong>This cannot be undone.</strong></p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          if (!window.confirm("Delete your Invento account for good?")) return;
          setBusy(true);
          setError("");
          try {
            const result = await deleteAccountWithPassword(String(values.get("email")), String(values.get("password")));
            setDone(result.shops ?? []);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Email
          <input autoComplete="username" name="email" type="email" required />
        </label>
        <label>
          Password
          <input autoComplete="current-password" name="password" type="password" required />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {busy ? "Deleting…" : "Delete my account"}
        </button>
      </form>
    </AuthLayout>
  );
}
