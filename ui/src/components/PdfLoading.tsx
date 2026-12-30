import type { FormEvent, ReactNode } from "react";
import type { PdfLock } from "../usePdfDocument.ts";

type PdfLoadingProps = { why: string; locked: PdfLock | null };

function PasswordForm({ locked }: { locked: PdfLock }): ReactNode {
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget).get("password");
    locked.answer(String(typed ?? ""));
  };
  return (
    <form className="pdf-locked" onSubmit={submit}>
      <label>
        {locked.wrong ? "That password does not open it. Try again:" : "This PDF needs a password:"}
        <input name="password" type="password" autoComplete="off" required />
      </label>
      <button type="submit">Open</button>
    </form>
  );
}

export default function PdfLoading({ why, locked }: PdfLoadingProps): ReactNode {
  return (
    <div className="work-none file-none" role="status">
      {why || (locked ? <PasswordForm locked={locked} /> : "Loading…")}
    </div>
  );
}
