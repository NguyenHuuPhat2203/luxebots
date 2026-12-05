import { useEffect, useRef, useState } from "react";
import type { MemoryBody } from "../../../src/core/wire.ts";
import Icon from "./Icon.tsx";
import { type Called, call, jsonInit, post } from "../api.ts";
import { about } from "../memory.ts";
import { ago, useDismiss, useResource } from "../shared.tsx";

/** What the agents remember about this project (Claude Code writes the files, every session
 *  starts by reading them): listed here so the human can read, correct and delete. A new `ping` (a bare /memory) opens it. */
export default function Memory(p: { ping: object | null }) {
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<{ name: string; text: string } | null>(null);
  const [refused, setRefused] = useState(""); // why the last change was refused, shown over the list
  const box = useRef<HTMLDivElement>(null);
  // asked each time the popover opens (a click, a bare /memory), and after each change; the last list stays meanwhile
  const memory = useResource<MemoryBody>(open ? "/api/memory" : null);
  const { load } = memory;
  const files = memory.data?.files ?? [];
  const facts = memory.data?.facts ?? [];
  const error = refused || memory.error; // why the last call was refused
  /** A change the human asked for: its refusal is shown and the list reloads; says whether it went through. */
  const change = async (request: Promise<Called<unknown>>) => {
    const r = await request;
    setRefused(r.ok ? "" : r.error);
    void load();
    return r.ok;
  };
  const forget = (id: number) => change(post(`/api/memory/facts/${id}/forget`, {}));
  const drop = (id: number) =>
    confirm(`Delete fact #${id} for good? Forget keeps it as history.`) &&
    change(call(`/api/memory/facts/${id}`, { method: "DELETE" }));
  const close = () => {
    setOpen(false);
    setEdit(null);
    setRefused("");
  };
  useDismiss(open, box, close);
  useEffect(() => {
    if (p.ping) setOpen(true); // a bare /memory
  }, [p.ping]);

  const save = async () => {
    if (
      edit &&
      (await change(
        call(`/api/memory/${encodeURIComponent(edit.name)}`, jsonInit("PUT", { text: edit.text })),
      ))
    )
      setEdit(null);
  };
  const remove = async () => {
    if (
      edit &&
      confirm(`Delete ${edit.name}? The agents will forget it.`) &&
      (await change(call(`/api/memory/${encodeURIComponent(edit.name)}`, { method: "DELETE" })))
    )
      setEdit(null);
  };

  return (
    <div className="pop" ref={box}>
      <button
        type="button"
        title="What the agents remember"
        aria-label="Agent memory"
        aria-expanded={open}
        onClick={() => {
          if (open) return close();
          setOpen(true);
        }}
      >
        <Icon name="book-open" />
      </button>
      {open && (
        <div className="pop-panel memory">
          <p className="pop-note">
            What the team remembers of this project: facts the agents and the gates recorded, and
            the auto memory's files.
          </p>
          {error && (
            <p className="pop-note" role="alert">
              {error}
            </p>
          )}
          {edit ? (
            <div className="memory-edit">
              <strong>{edit.name}</strong>
              <textarea
                value={edit.text}
                onChange={(e) => setEdit({ ...edit, text: e.target.value })}
                rows={12}
                spellCheck={false}
              />
              <div>
                <button type="button" onClick={() => setEdit(null)}>
                  Back
                </button>
                <button type="button" onClick={remove}>
                  Delete
                </button>
                <button type="button" className="primary" onClick={save}>
                  Save
                </button>
              </div>
            </div>
          ) : (
            <ul className="pop-list">
              {facts.length > 0 && <li className="none">Facts</li>}
              {facts.map((f) => (
                <li key={`fact-${f.id}`} className="fact">
                  <span>
                    #{f.id} {f.text}
                  </span>
                  <small>
                    {f.about.join(", ")} · {f.by} · {f.source}
                  </small>
                  {f.stale.length > 0 && (
                    <small className="chip" title={f.stale.join("\n")}>
                      changed since
                    </small>
                  )}
                  {f.waiting && <small className="chip">waiting</small>}
                  <div>
                    <button type="button" onClick={() => forget(f.id)}>
                      Forget
                    </button>
                    <button type="button" onClick={() => drop(f.id)}>
                      Delete
                    </button>
                  </div>
                </li>
              ))}
              {facts.length > 0 && <li className="none">Files</li>}
              {files.length === 0 && (
                <li className="none">
                  Nothing yet. Agents note here what they learn about the project and about you; you
                  can correct or delete anything.
                </li>
              )}
              {files.map((f) => (
                <li key={f.name}>
                  <button type="button" onClick={() => setEdit({ name: f.name, text: f.text })}>
                    <span>{f.name}</span>
                    <small>{about(f.text)}</small>
                    <time>{ago(f.updated)}</time>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
