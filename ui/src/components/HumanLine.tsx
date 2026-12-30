import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useState,
  type ChangeEvent,
} from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { useOpenFile } from "../blocks/openers.ts";
import { count } from "../format.ts";
import { focusOnMount } from "../rendering.ts";
import Icon, { type IconName } from "./Icon.tsx";

type HumanMessage = Extract<ChannelMessage, { type: "human" }>;

export type Forking = {
  fork: (row: number) => void;
  resend: (row: number, text: string) => void;
};

type Attachment = { icon: IconName; label: string };

function attachmentsOf(message: HumanMessage): Attachment[] {
  const pictures: Attachment[] = message.images
    ? [{ icon: "image", label: count(message.images, "image") }]
    : [];
  const pdfs = (message.pdfs ?? []).map(
    (name: string): Attachment => ({ icon: "file", label: name }),
  );
  return [...pictures, ...pdfs];
}

function Attached({ message }: { message: HumanMessage }): ReactNode {
  return attachmentsOf(message).map(
    (attachment: Attachment, index: number): ReactNode => (
      <span className="with" key={index}>
        <Icon name={attachment.icon} /> {attachment.label}
      </span>
    ),
  );
}

function InPdf({ about }: { about: NonNullable<HumanMessage["about"]> }): ReactNode {
  const open = useOpenFile();
  const { file, page, label, thread } = about;
  const name = file.slice(file.lastIndexOf("/") + 1);
  return (
    <button
      type="button"
      className="ghost in-pdf"
      title={`${label}: open it in ${file}`}
      disabled={open === null}
      onClick={(): void => open?.({ file, thread })}
    >
      <Icon name="file" /> {name}, page {page}: {label}
    </button>
  );
}

type ResendFieldProps = {
  text: string;
  onText: (text: string) => void;
  onCancel: () => void;
  onSend: () => void;
};

function ResendField({ text, onText, onCancel, onSend }: ResendFieldProps): ReactNode {
  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.key === "Escape") onCancel();
    else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) onSend();
  };
  return (
    <div className="resend">
      <textarea
        value={text}
        rows={3}
        ref={focusOnMount}
        aria-label="Edit the message"
        onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => onText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="actions shown">
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="ghost" disabled={!text.trim()} onClick={onSend}>
          <Icon name="git-branch" /> Fork &amp; send
        </button>
      </div>
    </div>
  );
}

type ForkActionsProps = { onFork: () => void; onEdit: () => void };

function ForkActions({ onFork, onEdit }: ForkActionsProps): ReactNode {
  return (
    <div className="actions">
      <button
        type="button"
        className="ghost"
        title="A new chat from here: the conversation as it was before this message, with the message in its composer"
        onClick={onFork}
      >
        <Icon name="git-branch" /> Fork from here
      </button>
      <button
        type="button"
        className="ghost"
        title="Fork from here and send the message again, changed"
        onClick={onEdit}
      >
        <Icon name="pencil" /> Edit &amp; resend
      </button>
    </div>
  );
}

type HumanLineProps = { message: HumanMessage; note: ReactNode; forking: Forking | null };

function canForkFrom(message: HumanMessage, forking: Forking | null): boolean {
  return forking !== null && message.id !== undefined && message.fork === true && !message.told;
}

export default function HumanLine({ message, note, forking }: HumanLineProps): ReactNode {
  const [editedText, setEditedText] = useState<string | null>(null);
  const row = message.id;
  const resend = (): void => {
    if (forking && row !== undefined && editedText?.trim()) forking.resend(row, editedText);
  };
  const fork = (): void => {
    if (row !== undefined) forking?.fork(row);
  };
  const isAttachmentListShown =
    !!(message.images || message.pdfs) && !!message.text && !message.about;
  return (
    <div className="human" data-row={row}>
      {editedText === null ? (
        <div className="bubble">{message.text || <Attached message={message} />}</div>
      ) : (
        <ResendField
          text={editedText}
          onText={setEditedText}
          onCancel={(): void => setEditedText(null)}
          onSend={resend}
        />
      )}
      {message.about && <InPdf about={message.about} />}
      {isAttachmentListShown && (
        <div className="told">
          <Attached message={message} />
        </div>
      )}
      {message.told && <div className="told">{note}</div>}
      {canForkFrom(message, forking) && editedText === null && (
        <ForkActions onFork={fork} onEdit={(): void => setEditedText(message.text)} />
      )}
    </div>
  );
}
