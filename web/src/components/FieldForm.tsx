import { type ReactNode, useState } from "react";

type Field = { label: string; placeholder: string; type?: "password" | "number" };

/** A form of text fields and one submit button, the handler the tabs share: trim the fields, send nothing while one is
 *  empty, then `send` the trimmed values. `send` says whether the request got an answer: the fields clear then, and keep
 *  what was typed only when it failed (no answer, or a 4xx or 5xx such as 403 or 404). An area command that the server
 *  refuses in its reply text still answers 200, so its fields clear; the refusal shows under the form. `children` are
 *  more buttons after the submit one. */
export default function FieldForm(p: {
  fields: Field[];
  submit: ReactNode;
  primary?: boolean;
  busy: boolean;
  send: (values: string[]) => Promise<boolean>;
  children?: ReactNode;
}) {
  const [values, setValues] = useState(() => p.fields.map(() => ""));
  const go = async () => {
    const trimmed = values.map((v) => v.trim());
    if (trimmed.some((v) => !v)) return;
    if (await p.send(trimmed)) setValues(p.fields.map(() => ""));
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      {p.fields.map((f, i) => (
        <input
          key={f.label}
          type={f.type}
          min={f.type === "number" ? 1 : undefined}
          autoComplete="off"
          placeholder={f.placeholder}
          aria-label={f.label}
          value={values[i]}
          onChange={(e) => setValues(values.map((v, k) => (k === i ? e.target.value : v)))}
        />
      ))}
      <button className={p.primary ? "primary" : undefined} type="submit" disabled={p.busy}>
        {p.submit}
      </button>
      {p.children}
    </form>
  );
}
