import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ChannelMsg, CodeBody, CodeFileBody } from "../../../src/core/wire.ts";
import { call, jsonInit } from "../api.ts";
import { moreHead } from "../blocks.ts";
import { Path } from "../blocks/Frame.tsx";
import {
  follow,
  inOrder,
  type LineNote,
  lineNotesText,
  Loader,
  type Row,
  touches,
} from "../changes.ts";
import type { Draft } from "../compose.ts";
import { above, found, type Node, rowsOf, type Spot, treeOf } from "../files.ts";
import { useLineNotes } from "../useLineNotes.ts";
import Icon from "./Icon.tsx";
import NotedLines, { notedPast } from "./NotedLines.tsx";
import UnsentNotes from "./UnsentNotes.tsx";
import "../styles/changes.css";
import "../styles/files.css";

/** Kept while the page lives, for the tab picked again: the notes of each chat not sent, what was typed into a file and not
 *  saved (with the hash of the text it was made from), and the folders that are open. */
const drafts = new Map<string, LineNote[]>();
const edits = new Map<string, { text: string; base: string }>();
const unfolded = new Set<string>();

/** Lines of a file before the fold: more would make the pane slow to open. */
const FOLD = 3000;

/** The open file as the server gave it, or (`body` null) why it did not. */
type Shown = { file: string; body: CodeFileBody | null; rows: Row[]; why: string };
const shownAs = (file: string, body: CodeFileBody | null, why = ""): Shown => ({
  file,
  body,
  rows: body?.text == null ? [] : rowsOf(body.text),
  why: body?.why ?? why,
});

/** The Files pane: the files of the folder the open chat works in (its own copy of the code, or the project's folder), to
 *  read, to write notes on for the agent, and to change by hand. `at`: the file open and the line it was opened at. A wide
 *  pane has the tree beside the file, a narrow one shows one of them. Both are read again when the chat's developer
 *  writes or its turn ends (`touches`). App gives each chat a pane of its own (`key`). */
export default function FilesPane(p: {
  chat: string;
  subscribe: (fn: (m: ChannelMsg) => void) => () => void;
  at: Spot | null;
  onOpen: (at: Spot | null) => void;
  onSend: (draft: Draft) => void;
}) {
  const { chat, subscribe, at, onOpen } = p;
  const file = at?.file ?? "";
  const [code, setCode] = useState<CodeBody | null>(null);
  const [why, setWhy] = useState("");
  const [shown, setShown] = useState<Shown | null>(null);
  const line = useLineNotes(drafts, chat);
  const { keep, add } = line;
  const loader = useRef<Loader<Shown> | null>(null);
  const show = useCallback(
    (s: Shown) => {
      if (s.body) keep((now) => follow(now, s.file, s.rows)); // each note goes with its line
      setShown(s);
    },
    [keep],
  );

  useEffect(() => {
    const l = new Loader<CodeBody>(
      async () => {
        const r = await call<CodeBody>(`/api/code?chat=${encodeURIComponent(chat)}`);
        if (!r.ok) throw new Error(r.error);
        return r.body;
      },
      setCode,
      setWhy,
    );
    l.poke();
    const off = subscribe((m) => {
      if (!touches(m, chat)) return;
      l.poke();
      loader.current?.poke();
    });
    return () => {
      off();
      l.stop();
    };
  }, [chat, subscribe]);

  useEffect(() => {
    if (file === "") return setShown(null);
    const l = new Loader<Shown>(
      async () => {
        const r = await call<CodeFileBody>(address(chat, file));
        return shownAs(file, r.ok ? r.body : null, r.ok ? "" : r.error);
      },
      show,
      setWhy,
    );
    loader.current = l;
    l.poke();
    return () => {
      loader.current = null;
      l.stop();
    };
  }, [chat, file, show]);

  const note = useCallback((row: Row, place: number) => add(file, row, place), [add, file]);
  const notes = inOrder(line.notes, [...new Set(line.notes.map((n) => n.file))]);
  const written = notes.filter((n) => n.text.trim() !== "");
  const send = () => {
    if (written.length === 0) return;
    keep(() => []);
    p.onSend({ text: lineNotesText(written, "these lines"), images: [] });
  };
  if (!code)
    return (
      <p className="work-none fl-none" role="status">
        {why || "Loading…"}
      </p>
    );
  return (
    <>
      <div className="files" data-file={file === "" ? undefined : ""}>
        <Tree code={code} open={file} notes={notes} onOpen={(f) => onOpen({ file: f })} />
        {file !== "" && (
          <section className="fl-file" aria-label={file}>
            {shown?.file === file ? (
              <File
                key={file}
                chat={chat}
                shown={shown}
                at={at}
                onClose={() => onOpen(null)}
                reload={() => loader.current?.poke()}
                onSaved={show}
                lines={{
                  notes,
                  onNote: note,
                  onText: line.write,
                  onDrop: line.drop,
                  onSend: send,
                }}
              />
            ) : (
              <p className="work-none fl-none" role="status">
                Loading…
              </p>
            )}
          </section>
        )}
      </div>
      {notes.length > 0 && (
        <UnsentNotes
          where="the file"
          lost={notes.filter((n) => n.gone)}
          written={written.length}
          onDrop={line.drop}
          onDiscard={() => keep(() => [])}
          onSend={send}
        />
      )}
    </>
  );
}

const address = (chat: string, file: string) =>
  `/api/code/file?chat=${encodeURIComponent(chat)}&file=${encodeURIComponent(file)}`;

/** The folders and files, and the field that finds one by its name. */
function Tree(p: {
  code: CodeBody;
  open: string;
  notes: readonly LineNote[];
  onOpen: (file: string) => void;
}) {
  const { files, copy } = p.code;
  const [q, setQ] = useState("");
  const [, redraw] = useState(0);
  const tree = useMemo(() => treeOf(files), [files]);
  const shown = useRef("");
  if (shown.current !== p.open) {
    shown.current = p.open; // a file opened from elsewhere shows where it is
    for (const dir of above(p.open)) unfolded.add(dir);
  }
  const flip = (dir: string) => {
    if (!unfolded.delete(dir)) unfolded.add(dir);
    redraw((n) => n + 1);
  };
  const leaf = (path: string, name: ReactNode, depth: number) => {
    const n = p.notes.filter((x) => x.file === path).length;
    return (
      <li key={path}>
        <button
          type="button"
          title={path}
          aria-current={path === p.open || undefined}
          style={{ paddingLeft: 10 + depth * 16 }}
          onClick={() => p.onOpen(path)}
        >
          <Icon name="file" />
          <span>{name}</span>
          {n > 0 && <small className="cf-mine">{n === 1 ? "1 note" : `${n} notes`}</small>}
        </button>
      </li>
    );
  };
  const rows = (nodes: readonly Node[], depth: number): ReactNode =>
    nodes.map((n) => {
      if (!n.kids) return leaf(n.path, n.name, depth);
      const open = unfolded.has(n.path);
      return (
        <li key={n.path}>
          <button
            type="button"
            aria-expanded={open}
            style={{ paddingLeft: 10 + depth * 16 }}
            onClick={() => flip(n.path)}
          >
            <Icon name={open ? "chevron-down" : "chevron-right"} />
            <span>{n.name}</span>
          </button>
          {open && <ul>{rows(n.kids, depth + 1)}</ul>}
        </li>
      );
    });
  const hits = q.trim() === "" ? null : found(files, q);
  return (
    <nav className="fl-tree" aria-label="Files">
      <input
        type="text"
        aria-label="Find a file"
        placeholder="Find a file"
        spellCheck={false}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && hits?.[0]) p.onOpen(hits[0]);
          if (e.key === "Escape") setQ("");
        }}
      />
      <p>{copy ? "This task's own copy of the code" : "Your project's folder"}</p>
      <ul>
        {hits ? hits.map((f) => leaf(f, <Path path={f} />, 0)) : rows(tree, 0)}
        {(hits ?? files).length === 0 && (
          <li className="work-none">{hits ? "No file has that name." : "No files yet."}</li>
        )}
      </ul>
    </nav>
  );
}

/** The open file: its lines, or its text in a field while the human changes it. What is typed waits in `edits` until it is
 *  saved or dropped. */
function File(p: {
  chat: string;
  shown: Shown;
  at: Spot | null;
  onClose: () => void;
  reload: () => void;
  onSaved: (now: Shown) => void;
  lines: Omit<ComponentProps<typeof NotedLines>, "file" | "rows">;
}) {
  const { chat, shown, at } = p;
  const { file, body, rows } = shown;
  const id = `${chat}|${file}`;
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState("");
  const [saving, setSaving] = useState(false);
  const [more, setMore] = useState(false);
  const view = useRef<HTMLDivElement>(null);
  const edit = edits.get(id);
  const put = (next: { text: string; base: string } | null) => {
    if (next) edits.set(id, next);
    else edits.delete(id);
    setFailed("");
    redraw((n) => n + 1);
  };
  const all = more || (at?.line ?? 0) > FOLD || notedPast(FOLD, rows, p.lines.notes, file);
  const lines = all ? rows : rows.slice(0, FOLD);
  useEffect(() => {
    if (!at?.line) return;
    const row = view.current?.querySelector<HTMLElement>(`.lno[data-n="${at.line}"]`);
    if (!row || !view.current) return;
    const { top, height } = view.current.getBoundingClientRect();
    view.current.scrollTop += row.getBoundingClientRect().top - top - height / 2; // the pane alone: `scrollIntoView` moves the page too
    row.focus({ preventScroll: true });
  }, [at]);

  const source = body?.text != null ? body : null; // null: there is no text to show
  const moved = !!edit && !!source && source.hash !== edit.base; // written over since the editing began
  const save = async (base: string) => {
    if (!edit || saving) return;
    setSaving(true);
    const { text } = edit;
    const r = await call<{ hash: string }>(address(chat, file), jsonInit("PUT", { text, base }));
    setSaving(false);
    if (r.ok) {
      const now = edits.get(id);
      put(now && now.text !== text ? { text: now.text, base: r.body.hash } : null); // typed on while it was saved
      p.onSaved(shownAs(file, { text, hash: r.body.hash }));
    } else if (r.status === 409)
      p.reload(); // which shows that it moved
    else setFailed(r.error);
  };
  const text = source?.text.replaceAll("\r\n", "\n"); // as a field gives it back
  const dirty = !!edit && edit.text !== text;
  return (
    <>
      <div className="cv-bar">
        <button
          type="button"
          className="ib fl-back"
          title="All files"
          aria-label="All files"
          onClick={p.onClose}
        >
          <Icon name="chevron-left" />
        </button>
        <h2 title={file}>
          <bdi>
            <Path path={file} />
          </bdi>
        </h2>
        {source && text !== undefined && !edit && (
          <button type="button" onClick={() => put({ text, base: source.hash })}>
            <Icon name="pencil" />
            Edit
          </button>
        )}
        {edit && (
          <>
            <button
              type="button"
              onClick={() => {
                if (!dirty || confirm("Throw away what you typed?")) put(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              title="Ctrl+S"
              disabled={!dirty || saving || moved}
              onClick={() => void save(edit.base)}
            >
              Save
            </button>
          </>
        )}
      </div>
      {failed && (
        <p className="fl-why" role="alert">
          {failed}
        </p>
      )}
      {moved && source && (
        <div className="fl-why" role="alert">
          <p>This file was changed while you were editing it.</p>
          <button type="button" onClick={() => put(null)}>
            Show the new one
          </button>
          <button type="button" onClick={() => void save(source.hash)}>
            Save mine over it
          </button>
        </div>
      )}
      {!source && !edit ? (
        <p className="work-none fl-none">{shown.why}</p>
      ) : (
        <div className="fl-view" ref={view}>
          {edit ? (
            <Editor
              file={file}
              text={edit.text}
              onText={(t) => put({ ...edit, text: t })}
              onSave={() => {
                if (dirty && !moved) void save(edit.base);
              }}
            />
          ) : rows.length === 0 ? (
            <p className="work-none fl-none">This file is empty.</p>
          ) : (
            <div className="cdiff">
              <NotedLines {...p.lines} file={file} rows={lines} />
              {lines.length < rows.length && (
                <button type="button" className="cmore" onClick={() => setMore(true)}>
                  {moreHead(rows.length - lines.length)}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** The file's text in a field as tall and as wide as it, with the numbers of its lines beside it: the pane scrolls, so it
 *  stays where the human was reading. */
function Editor(p: {
  file: string;
  text: string;
  onText: (text: string) => void;
  onSave: () => void;
}) {
  const lines = p.text.split("\n").length;
  const focus = useCallback((el: HTMLTextAreaElement | null) => {
    el?.setSelectionRange(0, 0);
    el?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="fl-edit">
      <pre aria-hidden>{Array.from({ length: lines }, (_, i) => i + 1).join("\n")}</pre>
      <textarea
        ref={focus}
        aria-label={`Text of ${p.file}`}
        wrap="off"
        rows={lines}
        spellCheck={false}
        autoComplete="off"
        value={p.text}
        onChange={(e) => p.onText(e.target.value)}
        onKeyDown={(e) => {
          if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
          e.preventDefault(); // the browser's own "save page"
          p.onSave();
        }}
      />
    </div>
  );
}
