import type { ChangeEvent, ReactNode } from "react";

type SlipDetailsProps = {
  text: string;
  edit: string | null;
  isInvalid: boolean;
  onEdit: (text: string) => void;
};

export default function SlipDetails({
  text,
  edit,
  isInvalid,
  onEdit,
}: SlipDetailsProps): ReactNode {
  if (edit === null) return <pre className="ask-text">{text}</pre>;
  return (
    <textarea
      className={`ask-edit${isInvalid ? " bad" : ""}`}
      value={edit}
      onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => onEdit(event.target.value)}
      aria-label="Edited JSON"
    />
  );
}
