import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ChannelMessage, CodeBody, FileAct } from "../../../src/core/wire.ts";
import { request, post } from "../api.ts";
import { Path } from "../blocks/Frame.tsx";
import { Loader, touches } from "../change_view.ts";
import { above, found, type Node, treeOf } from "../file_tree.ts";
import Icon from "./Icon.tsx";
import "../styles/files.css";

/** The folders that are open, kept while the page lives. */
const unfolded = new Set<string>();

/** The Files pane: the files of the folder the open chat works in (its own copy of the code, or the project's folder). A click
 *  shows one in the middle column, a double click keeps its tab there (`loose` false). `open` is the one shown there now.
 *  `find`: the field that finds a file is asked for, and takes the focus. Read again when the chat's developer writes or its
 *  turn ends (`touches`), and after what the human did to a file here. App gives each chat a pane of its own (`key`). */
export default function FilesPane(
  p: Files & { subscribe: (fn: (m: ChannelMessage) => void) => () => void },
) {
  const { chat, subscribe } = p;
  const [code, setCode] = useState<CodeBody | null>(null);
  const [why, setWhy] = useState("");
  const loader = useRef<Loader<CodeBody> | null>(null);
  useEffect(() => {
    const l = new Loader<CodeBody>(
      async () => {
        const r = await request<CodeBody>(`/api/code?chat=${encodeURIComponent(chat)}`);
        if (!r.ok) throw new Error(r.error);
        return r.body;
      },
      setCode,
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
  }, [chat, subscribe]);
  if (code) return <Tree {...p} code={code} again={() => loader.current?.poke()} />;
  return (
    <p className="work-none fl-none" role="status">
      {why || "Loading…"}
    </p>
  );
}

interface Files {
  chat: string;
  open: string;
  onOpen: (file: string, loose: boolean) => void;
  /** something was typed in it that is not saved */
  typed: (file: string) => boolean;
  onRenamed: (file: string, to: string) => void;
  onDeleted: (file: string) => void;
  find: boolean;
  onFound: () => void;
}

/** The folders and files, the field that finds one by its name, and what can be done to one: a new file, in a folder too, a
 *  new name (F2), away with it (Delete). */
function Tree(p: Files & { code: CodeBody; again: () => void }) {
  const { files, copy } = p.code;
  const [q, setQ] = useState("");
  const [, redraw] = useState(0);
  /** the name that is being typed: of a new file in the folder `dir` ("" or ending in `/`), or a new one for `file` */
  const [naming, setNaming] = useState<{ dir: string } | { file: string } | null>(null);
  const [failed, setFailed] = useState("");
  const tree = useMemo(() => treeOf(files), [files]);
  const shown = useRef("");
  if (shown.current !== p.open) {
    shown.current = p.open; // a file opened from elsewhere shows where it is
    for (const dir of above(p.open)) unfolded.add(dir);
  }
  const field = useRef<HTMLInputElement>(null);
  const { find, onFound } = p;
  useEffect(() => {
    if (!find) return;
    field.current?.select();
    field.current?.focus();
    onFound();
  }, [find, onFound]);
  const flip = (dir: string) => {
    if (!unfolded.delete(dir)) unfolded.add(dir);
    redraw((n) => n + 1);
  };
  const act = async (a: FileAct) => {
    setFailed("");
    const r = await post<{ file: string }>(`/api/code/file?chat=${encodeURIComponent(p.chat)}`, a);
    p.again();
    return r;
  };
  const make = async (file: string) => {
    const r = await act({ do: "create", file });
    if (!r.ok) return r.error;
    p.onOpen(r.body.file, false);
    return "";
  };
  const rename = (file: string) => async (to: string) => {
    if (to.trim() === file) return "";
    const r = await act({ do: "rename", file, to });
    if (!r.ok) return r.error;
    p.onRenamed(file, r.body.file);
    return "";
  };
  const remove = async (file: string) => {
    const lost = p.typed(file) ? " What you typed in it and did not save is lost." : "";
    if (!confirm(`Delete ${file}? It goes to the Recycle Bin.${lost}`)) return;
    const r = await act({ do: "delete", file });
    if (r.ok) p.onDeleted(file);
    else setFailed(r.error);
  };
  const leaf = (path: string, name: ReactNode, depth: number) => {
    if (naming && "file" in naming && naming.file === path)
      return (
        <li key={path}>
          <NameForm
            label="Its name, with its folder"
            start={path}
            go="Rename"
            submit={rename(path)}
            onClose={() => setNaming(null)}
          />
        </li>
      );
    return (
      <li key={path}>
        <div className="fl-row">
          <button
            type="button"
            title={path}
            aria-current={path === p.open || undefined}
            aria-keyshortcuts="F2 Delete"
            style={{ paddingLeft: 10 + depth * 16 }}
            onClick={() => p.onOpen(path, true)}
            onDoubleClick={() => p.onOpen(path, false)}
            onKeyDown={(e) => {
              if (e.key === "F2") setNaming({ file: path });
              if (e.key === "Delete") void remove(path);
            }}
          >
            <Icon name="file" />
            <span>{name}</span>
          </button>
          {/* the keys do the same, so these are no stops of Tab */}
          <button
            type="button"
            className="fl-do"
            tabIndex={-1}
            title="Rename or move (F2)"
            aria-label={`Rename or move ${path}`}
            onClick={() => setNaming({ file: path })}
          >
            <Icon name="pencil" />
          </button>
          <button
            type="button"
            className="fl-do"
            tabIndex={-1}
            title="Delete (Del)"
            aria-label={`Delete ${path}`}
            onClick={() => void remove(path)}
          >
            <Icon name="trash-2" />
          </button>
        </div>
      </li>
    );
  };
  const rows = (nodes: readonly Node[], depth: number): ReactNode =>
    nodes.map((n) => {
      if (!n.kids) return leaf(n.path, n.name, depth);
      const open = unfolded.has(n.path);
      return (
        <li key={n.path}>
          <div className="fl-row">
            <button
              type="button"
              aria-expanded={open}
              style={{ paddingLeft: 10 + depth * 16 }}
              onClick={() => flip(n.path)}
            >
              <Icon name={open ? "chevron-down" : "chevron-right"} />
              <span>{n.name}</span>
            </button>
            <button
              type="button"
              className="fl-do"
              tabIndex={-1}
              title="New file in this folder"
              aria-label={`New file in ${n.path}`}
              onClick={() => setNaming({ dir: `${n.path}/` })}
            >
              <Icon name="file-plus" />
            </button>
          </div>
          {open && <ul>{rows(n.kids, depth + 1)}</ul>}
        </li>
      );
    });
  const hits = q.trim() === "" ? null : found(files, q);
  return (
    <nav className="fl-tree" aria-label="Files">
      <input
        ref={field}
        type="text"
        aria-label="Find a file"
        placeholder="Find a file"
        spellCheck={false}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && hits?.[0]) p.onOpen(hits[0], true);
          if (e.key === "Escape") setQ("");
        }}
      />
      <div className="fl-head">
        <p>{copy ? "This task's own copy of the code" : "Your project's folder"}</p>
        <button type="button" onClick={() => setNaming({ dir: "" })}>
          <Icon name="file-plus" />
          New file
        </button>
      </div>
      {naming && "dir" in naming && (
        <NameForm
          key={naming.dir}
          label="Name of the new file, with its folder"
          start={naming.dir}
          go="Create"
          submit={make}
          onClose={() => setNaming(null)}
        />
      )}
      {failed && (
        <p className="fl-failed" role="alert">
          {failed}
        </p>
      )}
      <ul>
        {hits ? hits.map((f) => leaf(f, <Path path={f} />, 0)) : rows(tree, 0)}
        {(hits ?? files).length === 0 && (
          <li className="work-none">{hits ? "No file has that name." : "No files yet."}</li>
        )}
      </ul>
    </nav>
  );
}

/** A field for a file's name. `submit` answers why it was not taken, "" when it was. Escape leaves things as they are. */
function NameForm(p: {
  label: string;
  start: string;
  go: string;
  submit: (name: string) => Promise<string>;
  onClose: () => void;
}) {
  const [name, setName] = useState(p.start);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (busy) return;
    setBusy(true);
    const refused = await p.submit(name);
    setBusy(false);
    if (refused) setWhy(refused);
    else p.onClose();
  };
  return (
    <form
      className="fl-name"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        p.onClose();
      }}
    >
      <label>
        {p.label}
        <input
          type="text"
          // biome-ignore lint/a11y/noAutofocus: the human just asked for this field, to type the name
          autoFocus
          spellCheck={false}
          placeholder="for example notes/plan.md"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onFocus={(e) => {
            const at = p.start.lastIndexOf("/") + 1; // the name itself is what is typed over, not its folder nor its ending
            const dot = p.start.lastIndexOf(".");
            e.target.setSelectionRange(at, dot > at ? dot : p.start.length);
          }}
        />
      </label>
      {why && (
        <p className="fl-failed" role="alert">
          {why}
        </p>
      )}
      <div>
        <button type="submit" className="primary" disabled={busy || name.trim() === ""}>
          {p.go}
        </button>
        <button type="button" className="ghost" onClick={p.onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
