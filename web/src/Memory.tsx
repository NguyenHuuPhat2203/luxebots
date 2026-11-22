import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "./Icon";
import { ago, type Called, call, jsonInit, post, useDismiss } from "./shared";

type File = { name: string; text: string; updated: number };
type Fact = {
  id: number;
  text: string;
  about: string[];
  by: string;
  source: string;
  stale: string[];
  waiting: boolean;
};
/** What a memory file is about: its frontmatter's `description`, else its first line of text. */
const about = (text: string) =>
  text.match(/^description:\s*(.+)$/m)?.[1] ??
  text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .split("\n")
    .find((l) => l.trim())
    ?.replace(/^#+\s*/, "") ??
  "";

/** What the agents remember about this project (Claude Code writes the files, every session
 *  starts by reading them): listed here so the human can read, correct and delete. A new `ping` (a bare /memory) opens it. */
export default function Memory(p: { ping: object | null }) {
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [facts, setFacts] = useState<Fact[]>([]);
  const [edit, setEdit] = useState<{ name: string; text: string } | null>(null);
  const [error, setError] = useState(""); // why the last call was refused, shown over the list
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const r = await call<{ files: File[]; facts?: Fact[] }>("/api/memory");
    if (!r.ok) return setError(r.error);
    setFiles(r.body.files);
    setFacts(r.body.facts ?? []);
  }, []);
  /** A change the human asked for: its refusal is shown and the list reloads; says whether it went through. */
  const change = async (request: Promise<Called<unknown>>) => {
    const r = await request;
    setError(r.ok ? "" : r.error);
    load();
    return r.ok;
  };
  const forget = (id: number) => change(post(`/api/memory/facts/${id}/forget`, {}));
  const drop = (id: number) =>
    confirm(`Delete fact #${id} for good? Forget keeps it as history.`) &&
    change(call(`/api/memory/facts/${id}`, { method: "DELETE" }));
  const close = () => {
    setOpen(false);
    setEdit(null);
    setError("");
  };
  useDismiss(open, box, close);
  useEffect(() => {
    if (!p.ping) return;
    load(); // a bare /memory
    setOpen(true);
  }, [p.ping, load]);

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
          load();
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
