import type { ChangeEvent, ReactNode } from "react";
import type { NoteVersion } from "../../../src/core/wire.ts";
import type { NoteEditor as Editor, OpenNote } from "../useNoteEditor.ts";
import NoteHistory from "./NoteHistory.tsx";

type NoteEditorProps = { note: OpenNote; editor: Editor };

export default function NoteEditor({ note, editor }: NoteEditorProps): ReactNode {
  const { draft, hasClash, isHistoryShown } = editor;
  return (
    <div className="memory-edit">
      <strong>{note.name}</strong>
      <textarea
        value={note.text}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
          editor.setNote({ ...note, text: event.target.value })
        }
        rows={12}
        spellCheck={false}
      />
      {draft !== null && (
        <>
          <small>Your draft, from before the reload:</small>
          <pre className="memory-draft">{draft}</pre>
        </>
      )}
      {hasClash && <ClashSlip editor={editor} />}
      <div>
        <button type="button" onClick={editor.close}>
          Back
        </button>
        <button
          type="button"
          aria-pressed={isHistoryShown}
          onClick={(): void => editor.setIsHistoryShown(!isHistoryShown)}
        >
          History
        </button>
        <button type="button" onClick={(): void => void editor.remove()}>
          Delete
        </button>
        <button type="button" className="primary" onClick={(): void => void editor.save(note.base)}>
          Save
        </button>
      </div>
      {isHistoryShown && (
        <NoteHistory
          name={note.name}
          onRestore={(version: NoteVersion): void => void editor.restore(version)}
        />
      )}
    </div>
  );
}

function ClashSlip({ editor }: { editor: Editor }): ReactNode {
  return (
    <div className="ask" role="alert">
      <div className="ask-title">An agent changed this note after you opened it</div>
      <div className="ask-row">
        <button type="button" className="primary" onClick={(): void => void editor.reload()}>
          Reload, keep my draft beside it
        </button>
        <button type="button" onClick={(): void => void editor.overwrite()}>
          Save mine over it
        </button>
      </div>
    </div>
  );
}
