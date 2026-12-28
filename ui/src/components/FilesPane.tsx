import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ChannelMsg, CodeBody } from "../../../src/core/wire.ts";
import { call } from "../api.ts";
import { Path } from "../blocks/Frame.tsx";
import { Loader, touches } from "../changes.ts";
import { above, found, type Node, treeOf } from "../files.ts";
import Icon from "./Icon.tsx";
import "../styles/files.css";

/** The folders that are open, kept while the page lives. */
const unfolded = new Set<string>();

/** The Files pane: the files of the folder the open chat works in (its own copy of the code, or the project's folder). A click
 *  shows one in the middle column, a double click keeps its tab there (`loose` false). `open` is the one shown there now.
 *  `find`: the field that finds a file is asked for, and takes the focus. Read again when the chat's developer writes or its
 *  turn ends (`touches`). App gives each chat a pane of its own (`key`). */
export default function FilesPane(p: {
  chat: string;
  subscribe: (fn: (m: ChannelMsg) => void) => () => void;
  open: string;
  onOpen: (file: string, loose: boolean) => void;
  find: boolean;
  onFound: () => void;
}) {
  const { chat, subscribe } = p;
  const [code, setCode] = useState<CodeBody | null>(null);
  const [why, setWhy] = useState("");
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
      if (touches(m, chat)) l.poke();
    });
    return () => {
      off();
      l.stop();
    };
  }, [chat, subscribe]);
  if (code) return <Tree {...p} code={code} />;
  return (
    <p className="work-none fl-none" role="status">
      {why || "Loading…"}
    </p>
  );
}

/** The folders and files, and the field that finds one by its name. */
function Tree(p: {
  code: CodeBody;
  open: string;
  onOpen: (file: string, loose: boolean) => void;
  find: boolean;
  onFound: () => void;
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
  const leaf = (path: string, name: ReactNode, depth: number) => {
    return (
      <li key={path}>
        <button
          type="button"
          title={path}
          aria-current={path === p.open || undefined}
          style={{ paddingLeft: 10 + depth * 16 }}
          onClick={() => p.onOpen(path, true)}
          onDoubleClick={() => p.onOpen(path, false)}
        >
          <Icon name="file" />
          <span>{name}</span>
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
