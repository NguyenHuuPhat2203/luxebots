import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { ChannelMessage, CodeFileBody } from "../../../src/core/wire.ts";
import { request, jsonInit } from "../api.ts";
import { Path } from "../blocks/Frame.tsx";
import {
  type Buffer,
  bufferOf,
  type Editor,
  editorKit,
  isClean,
  type MonacoModule,
  openBuffer,
  withLfEndings,
  reloadFromDisk,
} from "../editor_buffers.ts";
import { follow, inOrder, type LineNote, lineNotesText, Loader, touches } from "../change_view.ts";
import type { Draft } from "../composer.ts";
import { rowsOf, type Spot } from "../file_tree.ts";
import { unsaved } from "../unsaved_text.ts";
import { fileAt } from "../useFileText.ts";
import { useLineNotes } from "../useLineNotes.ts";
import Icon from "./Icon.tsx";
import "../styles/files.css";

/** The notes on lines written in each chat and not sent, kept while the page lives. */
const drafts = new Map<string, LineNote[]>();
/** The places that were scrolled to. */
const reached = new WeakSet<Spot>();

/** Monaco's `NeverGrowsWhenTypingAtEdges`: a mark stays on its line. */
const STAYS = 1;

type OnDisk = { text: string; hash: string };

/** One file in the middle column, in the editor of VS Code. `id` names its text in `buffers.ts`, which outlives this tab being
 *  shown; `at`: where it was opened. The file is read again when the chat's developer writes: a text with nothing unsaved
 *  follows it, one that has is left alone and the human picks. A click beside a line's number writes a note on it for the
 *  agent, sent with the others as one message. App gives each file a tab of its own (`key`). */
export default function FileTab(p: {
  id: string;
  chat: string;
  file: string;
  at: Spot | null;
  subscribe: (fn: (m: ChannelMessage) => void) => () => void;
  /** the human began to change it */
  onChange: () => void;
  onOpen: (at: Spot) => void;
  onSend: (draft: Draft) => void;
  /** the switch to the file's form to read, when it has one */
  views?: ReactNode;
}) {
  const { id, chat, file, at, subscribe } = p;
  const host = useRef<HTMLDivElement>(null);
  const [made, setMade] = useState<{ kit: MonacoModule; editor: Editor } | null>(null);
  const [disk, setDisk] = useState<OnDisk | null>(null);
  const [why, setWhy] = useState(""); // why there is no text to show, or why it could not be read again
  const [theirs, setTheirs] = useState<OnDisk | null>(null); // written over since the typing began
  const [failed, setFailed] = useState("");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(() => unsaved.get(id) !== undefined);
  const loader = useRef<Loader<CodeFileBody> | null>(null);
  const line = useLineNotes(drafts, chat);
  const { keep, add } = line;

  useEffect(() => {
    const l = new Loader<CodeFileBody>(
      async () => {
        const r = await request<CodeFileBody>(fileAt("file", chat, file));
        return r.ok ? r.body : { text: null, why: r.error };
      },
      (now) => {
        setWhy(now.why ?? "");
        if (now.text !== null) setDisk(now);
      },
      setWhy,
    );
    loader.current = l;
    l.poke();
    const off = subscribe((m) => {
      if (touches(m, chat)) l.poke();
    });
    return () => {
      off();
      l.stop();
    };
  }, [chat, file, subscribe]);

  useEffect(() => {
    let editor: Editor | null = null;
    let left = false;
    editorKit().then(
      (kit) => {
        if (left || !host.current) return;
        editor = kit.editor.create(host.current, {
          model: null,
          ariaLabel: file,
          automaticLayout: true,
          fixedOverflowWidgets: true,
          fontFamily: getComputedStyle(host.current).fontFamily,
          fontSize: 14,
          glyphMargin: true,
          padding: { top: 8, bottom: 8 },
          smoothScrolling: true,
          theme: "luxebots",
          unusualLineTerminators: "off", // saved as they are
        });
        setMade({ kit, editor });
      },
      () => setWhy("The editor did not load. Reload the page."),
    );
    return () => {
      left = true;
      const b = bufferOf(id);
      if (editor && b) b.view = editor.saveViewState();
      editor?.dispose();
    };
  }, [id, file]);

  /** The notes of this file on the lines of `text`, which somebody else wrote. */
  const settle = useCallback(
    (text: string) => keep((now) => follow(now, file, rowsOf(text))),
    [keep, file],
  );
  useEffect(() => {
    if (!made || !disk) return;
    const { kit, editor } = made;
    let b = bufferOf(id);
    if (!b) b = openBuffer(kit, id, file, disk);
    else if (disk.hash !== b.base && isClean(b)) reloadFromDisk(id, b, disk);
    setTheirs(disk.hash === b.base ? null : disk);
    setDirty(!isClean(b));
    settle(b.model.getValue());
    if (editor.getModel() === b.model) return;
    editor.setModel(b.model);
    if (b.view) editor.restoreViewState(b.view);
    editor.focus();
  }, [made, disk, id, file, settle]);

  const ready = made !== null && disk !== null; // a text read again does not scroll
  useEffect(() => {
    if (!made || !ready || !at?.line || reached.has(at)) return;
    reached.add(at); // the tab picked again is where the human left it
    const spot = { lineNumber: at.line, column: 1 };
    made.editor.revealPositionInCenter(spot);
    made.editor.setPosition(spot);
    made.editor.focus();
  }, [made, ready, at]);

  // the notes in the order they are sent, and those on lines of this file; the dot beside the line, and the plus where one can be written
  const notes = inOrder(line.notes, [...new Set(line.notes.map((n) => n.file))]);
  const here = notes.filter((n) => n.file === file && !n.gone);
  const latest = useRef({ here, onChange: p.onChange });
  latest.current = { here, onChange: p.onChange };
  const dots = useRef<{ ids: string[]; at: ReturnType<Editor["createDecorationsCollection"]> }>(
    null,
  );
  const write = useCallback(
    (n: number) => {
      const model = made?.editor.getModel();
      if (!model || n > model.getLineCount()) return;
      add(file, { k: "ctx", t: ` ${model.getLineContent(n)}`, side: "now", n }, n - 1);
    },
    [made, add, file],
  );
  const spots = here.map((n) => `${n.id}:${n.n}`).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `spots` is what is drawn of the notes; their words are not
  useEffect(() => {
    if (!made || !disk) return;
    dots.current ??= { ids: [], at: made.editor.createDecorationsCollection() };
    dots.current.ids = here.map((n) => n.id);
    dots.current.at.set(
      here.map((n) => ({
        range: new made.kit.Range(n.n, 1, n.n, 1),
        options: {
          isWholeLine: true,
          className: "fl-noted",
          glyphMarginClassName: "fl-dot",
          stickiness: STAYS,
        },
      })),
    );
  }, [made, disk, spots]);

  useEffect(() => {
    if (!made) return;
    const { editor, kit } = made;
    const plus = editor.createDecorationsCollection();
    const margin = kit.editor.MouseTargetType.GUTTER_GLYPH_MARGIN;
    const typed = () => {
      const b = bufferOf(id);
      if (!b) return;
      plus.clear();
      const clean = isClean(b);
      setDirty(!clean);
      setFailed("");
      if (clean) unsaved.drop(id);
      else {
        if (!unsaved.get(id)) latest.current.onChange();
        unsaved.put(id, { text: textOf(kit, b), base: b.base });
      }
      const { ids = [], at: drawn } = dots.current ?? {};
      const lines = new Map(drawn?.getRanges().map((r, i) => [ids[i], r.startLineNumber]));
      if (lines.size === 0) return;
      keep((now) =>
        now.map((note) => {
          const n = lines.get(note.id);
          return n ? { ...note, n, at: n - 1, quote: b.model.getLineContent(n) } : note;
        }),
      );
    };
    const off = [
      editor.onMouseMove((e) => {
        const n = e.target.position?.lineNumber;
        const taken = latest.current.here.some((x) => x.n === n);
        plus.set(
          n === undefined || taken
            ? []
            : [
                {
                  range: new kit.Range(n, 1, n, 1),
                  options: {
                    glyphMarginClassName: "fl-plus",
                    stickiness: STAYS,
                    glyphMarginHoverMessage: { value: "Write a note on this line for the agent" },
                  },
                },
              ],
        );
      }),
      editor.onMouseLeave(() => plus.clear()),
      editor.onMouseDown((e) => {
        if (e.target.type === margin && e.target.position) write(e.target.position.lineNumber);
      }),
      editor.addAction({
        id: "luxebots.note",
        label: "Write a note on this line for the agent",
        contextMenuGroupId: "navigation",
        run: (ed) => write(ed.getPosition()?.lineNumber ?? 1),
      }),
      editor.onDidChangeModelContent((e) => {
        if (!e.isFlush) queueMicrotask(typed); // a flush came from the disk; an undo puts its version right only after this
      }),
    ];
    return () => {
      for (const d of off) d.dispose();
      dots.current = null;
    };
  }, [made, id, keep, write]);

  const save = async (over: OnDisk | null = null) => {
    const b = bufferOf(id);
    if (!made || !b || saving || (theirs && !over) || (isClean(b) && !over)) return;
    setSaving(true);
    const version = b.model.getAlternativeVersionId();
    const text = textOf(made.kit, b);
    const r = await request<{ hash: string }>(
      fileAt("file", chat, file),
      jsonInit("PUT", { text, base: over?.hash ?? b.base }),
    );
    setSaving(false);
    if (r.ok) {
      Object.assign(b, { base: r.body.hash, clean: version });
      setTheirs(null);
      setFailed("");
      setDirty(!isClean(b));
      if (isClean(b)) unsaved.drop(id);
      else unsaved.put(id, { text: textOf(made.kit, b), base: b.base }); // typed on while it was saved
      setDisk({ text, hash: b.base });
    } else if (r.status === 409)
      loader.current?.poke(); // which shows that it moved
    else setFailed(r.error);
  };
  const showTheirs = () => {
    const b = bufferOf(id);
    if (!b || !theirs) return;
    reloadFromDisk(id, b, theirs);
    settle(theirs.text);
    setTheirs(null);
    setDirty(false);
  };
  const written = notes.filter((n) => n.text.trim() !== "");
  const send = () => {
    if (written.length === 0) return;
    keep(() => []);
    p.onSend({ text: lineNotesText(written, "these lines"), images: [] });
  };
  return (
    <section
      className="file-tab"
      aria-label={file}
      onKeyDown={(e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "s") return;
        e.preventDefault(); // the browser's own "save page"
        void save();
      }}
    >
      <div className="fl-bar">
        <p title={file}>
          <bdi>
            <Path path={file} />
          </bdi>
        </p>
        <button
          type="button"
          title="Write a note for the agent on the line the cursor is on"
          disabled={!made || !disk}
          onClick={() => write(made?.editor.getPosition()?.lineNumber ?? 1)}
        >
          <Icon name="pencil" />
          Note
        </button>
        <button
          type="button"
          className={dirty ? "primary" : undefined}
          title="Ctrl+S"
          disabled={!dirty || saving || theirs !== null}
          onClick={() => void save()}
        >
          Save
        </button>
        {p.views}
      </div>
      {(failed || (why && disk)) && (
        <p className="fl-why" role="alert">
          {failed || why}
        </p>
      )}
      {theirs && (
        <div className="fl-why" role="alert">
          <p>This file was changed while you were editing it.</p>
          <button type="button" onClick={showTheirs}>
            Show the new one
          </button>
          <button type="button" onClick={() => void save(theirs)}>
            Save mine over it
          </button>
        </div>
      )}
      <div className="fl-editor">
        <div ref={host} />
        {!(made && disk) && (
          <p className="work-none fl-none" role="status">
            {why || "Loading…"}
          </p>
        )}
      </div>
      {notes.length > 0 && (
        <div className="cv-notes fl-notes">
          <ol>
            {notes.map((n, i) => (
              <li key={n.id}>
                <b className="cv-pin">{i + 1}</b>
                <div>
                  <button
                    type="button"
                    className="fl-spot"
                    disabled={n.gone}
                    title={n.quote.trim()}
                    onClick={() => p.onOpen({ file: n.file, line: n.n })}
                  >
                    {n.file}, line {n.n}
                    {n.gone && " (this line is gone, the note can still be sent)"}
                  </button>
                  <textarea
                    id={`note-${n.id}`}
                    rows={1}
                    // biome-ignore lint/a11y/noAutofocus: the human just made this note, to write in it
                    autoFocus={n.text === "" && n.file === file}
                    aria-label={`Note ${i + 1}, on line ${n.n} of ${n.file}`}
                    placeholder="What should change here?"
                    value={n.text}
                    onChange={(e) => line.write(n.id, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send();
                      if (e.key === "Escape" && n.text.trim() === "") line.drop(n.id);
                    }}
                  />
                </div>
                <button
                  type="button"
                  className="ib"
                  title={`Delete note ${i + 1}`}
                  aria-label={`Delete note ${i + 1}`}
                  onClick={() => line.drop(n.id)}
                >
                  <Icon name="x" />
                </button>
              </li>
            ))}
          </ol>
          <div className="cv-send">
            <button
              type="button"
              className="primary"
              disabled={written.length === 0}
              title="Ctrl+Enter in a note"
              onClick={send}
            >
              Send to the agent
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

const textOf = (kit: MonacoModule, b: Buffer) =>
  withLfEndings(b.model.getValue(kit.editor.EndOfLinePreference.LF, true));
