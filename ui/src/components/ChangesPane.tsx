import { type ReactNode, useCallback } from "react";
import type { ChannelMessage, SlipMessage } from "../../../src/core/wire.ts";
import { post } from "../api.ts";
import { BoundedMap } from "../bounded_map.ts";
import { Path } from "./Path.tsx";
import { useOpenFile } from "../blocks/openers.ts";
import {
  type Change,
  changeSlip,
  fileNotes,
  inOrder,
  type LineNote,
  lineNotesText,
  type Row,
  totals,
} from "../change_view.ts";
import { writeCountOf } from "../change_writes.ts";
import type { Draft } from "../composer.ts";
import { checkText } from "../format.ts";
import { slipId } from "../slips.ts";
import { type ChangeAnswer, useChange } from "../useChange.ts";
import { type OpenDiff, useChangeDiff } from "../useChangeDiff.ts";
import { useLineNotes } from "../useLineNotes.ts";
import ChangeDiff from "./ChangeDiff.tsx";
import type { UncommittedChanges } from "./GitPane.tsx";
import Icon from "./Icon.tsx";
import UnsentNotes from "./UnsentNotes.tsx";
import "../styles/changes.css";

const MAX_DRAFT_CHATS = 50;
const drafts = new BoundedMap<string, LineNote[]>(MAX_DRAFT_CHATS);

type ChangesPaneProps = {
  chat: string;
  notesKey: string;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
  slips: readonly SlipMessage[];
  onOpenSlip: (id: string, chat: string) => void;
  file: string | null | undefined;
  onFile: (file: string | null) => void;
  onSend: (draft: Draft) => void;
  uncommitted: UncommittedChanges | null;
};

function openFileOf(change: Change | null | undefined, file: string | null | undefined): string {
  const files = change?.files ?? [];
  const picked = files.find((entry) => entry.file === file)?.file;
  return picked ?? (file === null ? "" : (files[0]?.file ?? ""));
}

function revisionOf(answer: ChangeAnswer | undefined, file: string): string {
  const change = answer?.change;
  const entry = change?.files.find((candidate) => candidate.file === file);
  if (!answer || !change || !entry) return "";
  const { added, removed, endings, edited } = entry;
  const writes = writeCountOf(answer.writes, file);
  return [change.id, added, removed, endings, edited, writes].join(":");
}

export default function ChangesPane(props: ChangesPaneProps): ReactNode {
  const { chat, notesKey, subscribe, file, onSend, uncommitted } = props;
  const { answer, loadError, setLoadError, reload } = useChange(chat, subscribe);
  const change = answer?.change;
  const lineNotes = useLineNotes(drafts, notesKey);
  const { keep, add, write, drop } = lineNotes;
  const open = openFileOf(change, file);
  const diff = useChangeDiff({
    chat,
    file: open,
    revision: revisionOf(answer, open),
    keepNotes: keep,
  });
  const onNote = useCallback((row: Row, position: number) => add(open, row, position), [add, open]);

  const putBack = async (): Promise<void> => {
    const question = `Put ${open} back as it was before the agent's change? What it holds now is lost, and a file the agent made is deleted.`;
    if (!confirm(question)) return;
    const reply = await post("/api/changes/back", { chat, file: open });
    setLoadError(reply.ok ? "" : reply.error);
    reload();
  };
  const files = change?.files ?? [];
  const notes = inOrder(
    lineNotes.notes,
    files.map((entry) => entry.file),
  );
  const written = notes.filter((note) => note.text.trim() !== "");
  const send = (): void => {
    if (written.length === 0) return;
    keep((): LineNote[] => []);
    onSend({ text: lineNotesText(written), images: [] });
  };
  const unsent = change !== undefined && notes.length > 0 && (
    <UnsentNotes
      where="the change"
      lost={notes.filter((note) => note.gone || !files.some((entry) => entry.file === note.file))}
      written={written.length}
      onDrop={drop}
      onDiscard={(): void => keep((): LineNote[] => [])}
      onSend={send}
    />
  );
  if (!change)
    return (
      <>
        <NoChange change={change} uncommitted={uncommitted} loadError={loadError} />
        {unsent}
      </>
    );
  const notesEditor = { notes, onNote, onText: write, onDrop: drop, onSend: send };
  return (
    <>
      <div className="changes">
        <WaitingSlip change={change} {...props} />
        <section aria-labelledby="ch-files">
          <ChangedFiles change={change} notes={notes} open={open} onFile={props.onFile} />
          {open !== "" && diff?.file === open && (
            <OpenFileArea
              diff={diff}
              loadError={loadError}
              notesEditor={notesEditor}
              onPutBack={(): void => void putBack()}
            />
          )}
        </section>
        <ChangeChecks checks={change.checks} />
        <NoteList id="ch-held" title="Held for a human" lines={change.held} />
        <NoteList id="ch-hints" title="Also worth a look" lines={change.hints} />
        {uncommitted && (
          <details className="changes-left">
            <summary>
              Not committed in your folder<small>{uncommitted.files}</small>
            </summary>
            {uncommitted.form}
          </details>
        )}
      </div>
      {unsent}
    </>
  );
}

type NoChangeProps = {
  change: null | undefined;
  uncommitted: UncommittedChanges | null;
  loadError: string;
};

function NoChange({ change, uncommitted, loadError }: NoChangeProps): ReactNode {
  const status = change === null ? "No changes yet." : loadError || "Loading…";
  return (
    <div className="changes">
      {change === null && uncommitted ? (
        <section aria-labelledby="ch-left">
          <h2 id="ch-left">
            Not committed in your folder<small>{uncommitted.files}</small>
          </h2>
          {uncommitted.form}
        </section>
      ) : (
        <p className="work-none" role="status">
          {status}
        </p>
      )}
    </div>
  );
}

type WaitingSlipProps = { change: Change } & Pick<
  ChangesPaneProps,
  "slips" | "chat" | "onOpenSlip"
>;

function WaitingSlip({ change, slips, chat, onOpenSlip }: WaitingSlipProps): ReactNode {
  const slip = changeSlip(slips, chat);
  if (!change.waiting || !slip) return null;
  return (
    <ul className="needs">
      <li>
        <button type="button" onClick={(): void => onOpenSlip(slipId(slip), chat)}>
          <i className="need-dot" aria-hidden />
          <span>This change waits for your answer</span>
          <small>Open its slip in the chat</small>
        </button>
      </li>
    </ul>
  );
}

type ChangedFilesProps = {
  change: Change;
  notes: readonly LineNote[];
  open: string;
  onFile: (file: string | null) => void;
};

function ChangedFiles({ change, notes, open, onFile }: ChangedFilesProps): ReactNode {
  const lineTotals = totals(change.files);
  const noteCounts = new Map<string, number>();
  for (const note of notes) noteCounts.set(note.file, (noteCounts.get(note.file) ?? 0) + 1);
  return (
    <>
      <h2 id="ch-files">
        Files<small>{change.files.length}</small>
        <small className="changes-summary">
          <span className="add">+{lineTotals.added}</span>{" "}
          <span className="removed">−{lineTotals.removed}</span>
        </small>
      </h2>
      <ul className="changed-files">
        {change.files.map((entry) => (
          <ChangedFile
            key={entry.file}
            entry={entry}
            isOpen={open === entry.file}
            noteCount={noteCounts.get(entry.file) ?? 0}
            onFile={onFile}
          />
        ))}
      </ul>
    </>
  );
}

type ChangedFileProps = {
  entry: Change["files"][number];
  isOpen: boolean;
  noteCount: number;
  onFile: (file: string | null) => void;
};

function ChangedFile({ entry, isOpen, noteCount, onFile }: ChangedFileProps): ReactNode {
  const fileFlags = fileNotes(entry);
  return (
    <li>
      <button
        type="button"
        aria-pressed={isOpen}
        title={[entry.file, ...fileFlags.map((flag) => flag.title)].join("\n")}
        onClick={(): void => onFile(isOpen ? null : entry.file)}
      >
        <span className="changed-file-name">
          <Path path={entry.file} />
          {fileFlags.map((flag) => (
            <small key={flag.word} className="changed-file-note">
              {flag.word}
            </small>
          ))}
          {noteCount > 0 && (
            <small className="changed-file-mine">
              {noteCount} {noteCount === 1 ? "note" : "notes"}
            </small>
          )}
        </span>
        <span className="changed-file-counts">
          <span className="add">+{entry.added}</span>{" "}
          <span className="removed">−{entry.removed}</span>
        </span>
      </button>
    </li>
  );
}

type NotesEditor = {
  notes: readonly LineNote[];
  onNote: (row: Row, position: number) => void;
  onText: (id: string, text: string) => void;
  onDrop: (id: string) => void;
  onSend: () => void;
};

type OpenFileAreaProps = {
  diff: OpenDiff;
  loadError: string;
  notesEditor: NotesEditor;
  onPutBack: () => void;
};

function OpenFileArea({ diff, loadError, notesEditor, onPutBack }: OpenFileAreaProps): ReactNode {
  const openFile = useOpenFile();
  const { file } = diff;
  return (
    <>
      <div className="changes-hint">
        {notesEditor.notes.length === 0 && diff.rows.length > 0 && (
          <p className="work-none">Click a line to write a note on it for the agent.</p>
        )}
        <button type="button" className="ghost" onClick={onPutBack}>
          <Icon name="rotate-ccw" />
          Put this file back
        </button>
        {openFile && (
          <button type="button" className="ghost" onClick={(): void => openFile({ file })}>
            <Icon name="file" />
            Whole file
          </button>
        )}
      </div>
      {loadError && (
        <p className="work-none" role="alert">
          {loadError}
        </p>
      )}
      <ChangeDiff key={file} diff={diff} {...notesEditor} />
    </>
  );
}

function checkState(isOk: boolean | null | undefined): { className: string; icon: CheckIcon } {
  if (isOk === true) return { className: "passed", icon: "circle-check" };
  if (isOk === false) return { className: "bad", icon: "circle-x" };
  return { className: "", icon: "circle" };
}

type CheckIcon = "circle-check" | "circle-x" | "circle";

function ChangeChecks({ checks }: { checks: Change["checks"] }): ReactNode {
  return (
    <section aria-labelledby="ch-checks">
      <h2 id="ch-checks">Checks</h2>
      {checks.length === 0 ? (
        <p className="work-none">No check has run on this change yet.</p>
      ) : (
        <ul className="changes-checks">
          {checks.map((check) => {
            const { className, icon } = checkState(check.ok);
            return (
              <li key={check.name} className={className}>
                <Icon name={icon} />
                {checkText(check)}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

type NoteListProps = { id: string; title: string; lines: readonly string[] };

function NoteList({ id, title, lines }: NoteListProps): ReactNode {
  if (lines.length === 0) return null;
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <ul className="changes-notes">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}
