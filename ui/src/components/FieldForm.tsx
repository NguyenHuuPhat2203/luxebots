import { type ChangeEvent, type FormEvent, type ReactNode, useState } from "react";

type Field = { label: string; placeholder: string; type?: "password" | "number" };

type FieldFormProps = {
  fields: Field[];
  submit: ReactNode;
  primary?: boolean;
  busy: boolean;
  send: (values: string[]) => Promise<boolean>;
  children?: ReactNode;
};

export default function FieldForm({
  fields,
  submit,
  primary: isPrimary,
  busy: isBusy,
  send,
  children,
}: FieldFormProps): ReactNode {
  const empty = (): string[] => fields.map(() => "");
  const [values, setValues] = useState(empty);
  const sendTrimmed = async (): Promise<void> => {
    const trimmed = values.map((value: string) => value.trim());
    if (trimmed.some((value: string) => !value)) return;
    if (await send(trimmed)) setValues(empty());
  };
  return (
    <form
      onSubmit={(event: FormEvent): void => {
        event.preventDefault();
        void sendTrimmed();
      }}
    >
      {fields.map((field: Field, index: number) => (
        <input
          key={field.label}
          type={field.type}
          min={field.type === "number" ? 1 : undefined}
          autoComplete="off"
          placeholder={field.placeholder}
          aria-label={field.label}
          value={values[index]}
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            setValues(
              values.map((value: string, at: number) =>
                at === index ? event.target.value : value,
              ),
            )
          }
        />
      ))}
      <button className={isPrimary ? "primary" : undefined} type="submit" disabled={isBusy}>
        {submit}
      </button>
      {children}
    </form>
  );
}
