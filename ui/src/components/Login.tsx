import { type FormEvent, type ReactNode, useState } from "react";
import { post } from "../api.ts";
import { focusOnMount } from "../rendering.ts";

const UNAUTHORIZED = 401;

export default function Login(): ReactNode {
  const [error, setError] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setIsBusy(true);
    const key = new FormData(event.currentTarget).get("key");
    const reply = await post("/api/session", { key });
    if (reply.ok) return location.reload();
    setIsBusy(false);
    setError(reply.status === UNAUTHORIZED ? "This server does not know that key." : reply.error);
  };
  return (
    <main className="login">
      <form onSubmit={(event: FormEvent<HTMLFormElement>): void => void submit(event)}>
        <h1>luxebots</h1>
        <label htmlFor="key">Personal key</label>
        <input
          id="key"
          name="key"
          type="password"
          autoComplete="current-password"
          required
          ref={focusOnMount}
          aria-invalid={!!error}
          aria-describedby="key-help"
        />
        <p id="key-help" className={error ? "bad" : undefined} role={error ? "alert" : undefined}>
          {error || "The key your admin gave you, the same one VS Code uses."}
        </p>
        <button type="submit" className="primary" disabled={isBusy}>
          Sign in
        </button>
      </form>
    </main>
  );
}
