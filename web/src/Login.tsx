import { type FormEvent, useState } from "react";
import { jsonInit } from "./shared";

/** Company server only: sign in with the personal key the admin issued (`luxebots user add`).
 *  The server keeps it in an HttpOnly cookie; this page never stores it. */
export default function Login() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    const key = new FormData(e.currentTarget).get("key");
    const r = await fetch("/api/session", jsonInit("POST", { key })).catch(() => null);
    if (r?.ok) return location.reload();
    setBusy(false);
    setError(
      r?.status === 401 ? "This server does not know that key." : "Could not reach the server.",
    );
  };
  return (
    <main className="login">
      <form onSubmit={submit}>
        <h1>luxebots</h1>
        <label htmlFor="key">Personal key</label>
        <input
          id="key"
          name="key"
          type="password"
          autoComplete="current-password"
          required
          // biome-ignore lint/a11y/noAutofocus: the sign-in page has this one field
          autoFocus
          aria-invalid={!!error}
          aria-describedby="key-help"
        />
        <p id="key-help" className={error ? "bad" : undefined} role={error ? "alert" : undefined}>
          {error || "The key your admin gave you, the same one VS Code uses."}
        </p>
        <button type="submit" className="primary" disabled={busy}>
          Sign in
        </button>
      </form>
    </main>
  );
}
