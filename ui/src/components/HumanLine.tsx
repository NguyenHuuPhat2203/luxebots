import { type ReactNode, useState } from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { useOpenFile } from "../blocks/Frame.tsx";
import { count } from "../format.ts";
import Icon from "./Icon.tsx";

type Human = Extract<ChannelMessage, { type: "human" }>;

/** What a chat that can be forked lets its messages do: `fork` opens a new chat from the message at log row `row`
 *  (its words go to the new composer), `resend` forks and sends the edited words there. */
export type Forking = {
  fork: (row: number) => void;
  resend: (row: number, text: string) => void;
};

/** What a message carried: how many images, and its PDFs by name. */
function Attached({ m }: { m: Human }) {
  const pics = m.images ? [["image", count(m.images, "image")] as const] : [];
  const pdfs = (m.pdfs ?? []).map((name) => ["file", name] as const);
  return [...pics, ...pdfs].map(([icon, says], i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: two PDFs may have one name, and the list never changes
    <span className="with" key={i}>
      <Icon name={icon} /> {says}
    </span>
  ));
}

/** Where in a PDF the message was asked: it leads there. */
function InPdf({ about }: { about: NonNullable<Human["about"]> }) {
  const open = useOpenFile();
  const { file, page, label, thread } = about;
  const name = file.slice(file.lastIndexOf("/") + 1);
  return (
    <button
      type="button"
      className="ghost in-pdf"
      title={`${label}: open it in ${file}`}
      disabled={open === null}
      onClick={() => open?.({ file, thread })}
    >
      <Icon name="file" /> {name}, page {page}: {label}
    </button>
  );
}

/** A message of the human, in a bubble. One whose turn kept a fork point (`fork`, never a steer) shows two buttons
 *  on hover or focus: "Fork from here" and "Edit & resend", which turns the bubble into a field for the new words. */
export default function HumanLine(p: { m: Human; note: ReactNode; forking: Forking | null }) {
  const { m, forking } = p;
  const [edit, setEdit] = useState<string | null>(null);
  const row = m.id;
  const forks = forking !== null && row !== undefined && m.fork === true && !m.told;
  const resend = () => {
    if (forking && row !== undefined && edit?.trim()) forking.resend(row, edit);
  };
  return (
    <div className="human" data-row={m.id}>
      {edit === null ? (
        <div className="bubble">
          {/* a message of files only shows them in the bubble, not an empty bubble */}
          {m.text || <Attached m={m} />}
        </div>
      ) : (
        <div className="resend">
          <textarea
            value={edit}
            rows={3}
            // biome-ignore lint/a11y/noAutofocus: the human asked to edit this message: the field is what they act on
            autoFocus
            aria-label="Edit the message"
            onChange={(e) => setEdit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEdit(null);
              else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) resend();
            }}
          />
          <div className="acts shown">
            <button type="button" className="ghost" onClick={() => setEdit(null)}>
              Cancel
            </button>
            <button type="button" className="ghost" disabled={!edit.trim()} onClick={resend}>
              <Icon name="git-branch" /> Fork &amp; send
            </button>
          </div>
        </div>
      )}
      {m.about && <InPdf about={m.about} />}
      {!!(m.images || m.pdfs) && !!m.text && !m.about && (
        <div className="told">
          <Attached m={m} />
        </div>
      )}
      {m.told && <div className="told">{p.note}</div>}
      {forks && edit === null && (
        <div className="acts">
          <button
            type="button"
            className="ghost"
            title="A new chat from here: the conversation as it was before this message, with the message in its composer"
            onClick={() => row !== undefined && forking?.fork(row)}
          >
            <Icon name="git-branch" /> Fork from here
          </button>
          <button
            type="button"
            className="ghost"
            title="Fork from here and send the message again, changed"
            onClick={() => setEdit(m.text)}
          >
            <Icon name="pencil" /> Edit &amp; resend
          </button>
        </div>
      )}
    </div>
  );
}
