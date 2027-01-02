import { type KeyboardEvent, type ReactNode, type RefObject, useCallback, useRef } from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { follow, inOrder, type LineNote, lineNotesText } from "../change_view.ts";
import type { Draft } from "../composer.ts";
import { rowsOf, type Spot } from "../file_tree.ts";
import { type BufferState, useEditorBuffer } from "../useEditorBuffer.ts";
import { type FileOnDisk, useFileOnDisk } from "../useFileOnDisk.ts";
import { type FileSave, useFileSave } from "../useFileSave.ts";
import { useLineNotes } from "../useLineNotes.ts";
import { type MonacoEditor, useMonacoEditor } from "../useMonacoEditor.ts";
import { useNoteGutter } from "../useNoteGutter.ts";
import { useRevealLine } from "../useRevealLine.ts";
import { FileNoteList } from "./FileNoteList.tsx";
import Icon from "./Icon.tsx";
import { Path } from "./Path.tsx";
import "../styles/files.css";

const draftsByChat = new Map<string, LineNote[]>();

type FileTabProps = {
  id: string;
  chat: string;
  file: string;
  openedAt: Spot | null;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
  onChange: () => void;
  onOpen: (spot: Spot) => void;
  onSend: (draft: Draft) => void;
  views?: ReactNode;
};

type Notes = ReturnType<typeof useLineNotes> & {
  ordered: LineNote[];
  written: LineNote[];
  send: () => void;
};

type FileEditor = {
  host: RefObject<HTMLDivElement | null>;
  disk: FileOnDisk;
  monaco: MonacoEditor | null;
  buffer: BufferState;
  notes: Notes;
  saving: FileSave;
  writeNote: (line: number) => void;
};

function useFileNotes(chat: string, onSend: FileTabProps["onSend"]): Notes {
  const lineNotes = useLineNotes(draftsByChat, chat);
  const files = [...new Set(lineNotes.notes.map((note) => note.file))];
  const ordered = inOrder(lineNotes.notes, files);
  const written = ordered.filter((note) => note.text.trim() !== "");
  const send = (): void => {
    if (written.length === 0) return;
    lineNotes.keep(() => []);
    onSend({ text: lineNotesText(written, "these lines"), images: [] });
  };
  return { ...lineNotes, ordered, written, send };
}

function useFileEditor({
  id,
  chat,
  file,
  openedAt: spot,
  subscribe,
  onChange,
  onSend,
}: FileTabProps): FileEditor {
  const host = useRef<HTMLDivElement>(null);
  const disk = useFileOnDisk({ chat, file, subscribe });
  const monaco = useMonacoEditor({ id, file, host, onFailure: disk.setRefusal });
  const notes = useFileNotes(chat, onSend);
  const { keep } = notes;
  const settle = useCallback(
    (text: string): void => keep((now) => follow(now, file, rowsOf(text))),
    [keep, file],
  );
  const buffer = useEditorBuffer({ id, file, monaco, disk: disk.disk, settle });
  useRevealLine(monaco, monaco !== null && disk.disk !== null, spot);
  const saving = useFileSave({ id, chat, file, monaco, disk, buffer, settle });
  const writeNote = useNoteGutter({
    id,
    file,
    monaco,
    disk: disk.disk,
    notesHere: notes.ordered.filter((note) => note.file === file && !note.gone),
    keep,
    add: notes.add,
    onChange,
    onTyped: (isUnsaved: boolean): void => {
      buffer.setDirty(isUnsaved);
      saving.setFailed("");
    },
  });
  return { host, disk, monaco, buffer, notes, saving, writeNote };
}

type FileTabBarProps = { file: string; editor: FileEditor; views: ReactNode };

function FileTabBar({ file, editor, views }: FileTabBarProps): ReactNode {
  const { monaco, disk, buffer, saving, writeNote } = editor;
  return (
    <div className="file-bar">
      <p title={file}>
        <bdi>
          <Path path={file} />
        </bdi>
      </p>
      <button
        type="button"
        title="Write a note for the agent on the line the cursor is on"
        disabled={!monaco || !disk.disk}
        onClick={(): void => writeNote(monaco?.editor.getPosition()?.lineNumber ?? 1)}
      >
        <Icon name="pencil" />
        Note
      </button>
      <button
        type="button"
        className={buffer.dirty ? "primary" : undefined}
        title="Ctrl+S"
        disabled={!buffer.dirty || saving.saving || buffer.theirs !== null}
        onClick={(): void => void saving.save()}
      >
        Save
      </button>
      {views}
    </div>
  );
}

function FileAlerts({ editor }: { editor: FileEditor }): ReactNode {
  const { disk, buffer, saving } = editor;
  const { theirs } = buffer;
  return (
    <>
      {(saving.failed || (disk.refusal && disk.disk)) && (
        <p className="file-why" role="alert">
          {saving.failed || disk.refusal}
        </p>
      )}
      {theirs && (
        <div className="file-why" role="alert">
          <p>This file was changed while you were editing it.</p>
          <button type="button" onClick={saving.showTheirs}>
            Show the new one
          </button>
          <button type="button" onClick={(): void => void saving.save(theirs)}>
            Save mine over it
          </button>
        </div>
      )}
    </>
  );
}

export default function FileTab(props: FileTabProps): ReactNode {
  const { file, onOpen, views } = props;
  const editor = useFileEditor(props);
  const { host, disk, monaco, notes, saving } = editor;
  return (
    <section
      className="file-tab"
      aria-label={file}
      onKeyDown={(event: KeyboardEvent): void => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "s")
          return;
        event.preventDefault();
        void saving.save();
      }}
    >
      <FileTabBar file={file} editor={editor} views={views} />
      <FileAlerts editor={editor} />
      <div className="file-editor">
        <div ref={host} />
        {!(monaco && disk.disk) && (
          <p className="work-none file-none" role="status">
            {disk.refusal || "Loading…"}
          </p>
        )}
      </div>
      {notes.ordered.length > 0 && (
        <FileNoteList
          notes={notes.ordered}
          file={file}
          isSendable={notes.written.length > 0}
          onOpen={onOpen}
          write={notes.write}
          drop={notes.drop}
          send={notes.send}
        />
      )}
    </section>
  );
}
