import { useEffect, useRef, useState } from "react";
import type { MemoryBody, NoteVersion } from "../../../src/core/wire.ts";
import Icon from "./Icon.tsx";
import { type CallResult, request, jsonInit, post } from "../api.ts";
import { about, lineDiff } from "../memory_note.ts";
import { timeAgo, useDismiss, useResource } from "../shared.tsx";

/** What the agents remember about this project (Claude Code writes the files, every session
 *  starts by reading them): listed here so the human can read, correct and delete. A new `ping` (a bare /memory) opens it. */
export default function Memory(p: { ping: object | null }) {
  const [open, setOpen] = useState(false);
  // base: the hash of the note as it was opened (null: it was gone), sent back so a save cannot overwrite a newer note
  const [edit, setEdit] = useState<{ name: string; text: string; base: string | null } | null>(
    null,
  );
  const [clash, setClash] = useState(false); // the note changed under the open editor: the slip asks what to do
  const [draft, setDraft] = useState<string | null>(null); // the human's text, kept beside the note after a reload
  const [showHistory, setShowHistory] = useState(false);
  const [refused, setRefused] = useState(""); // why the last change was refused, shown over the list
  const box = useRef<HTMLDivElement>(null);
  // asked each time the popover opens (a click, a bare /memory), and after each change; the last list stays meanwhile
  const memory = useResource<MemoryBody>(open ? "/api/memory" : null);
  const { load } = memory;
  const url = edit && `/api/memory/${encodeURIComponent(edit.name)}`;
  const history = useResource<NoteVersion[]>(url && showHistory ? `${url}/history` : null);
  const files = memory.data?.files ?? [];
  const facts = memory.data?.facts ?? [];
  const error = refused || memory.error; // why the last call was refused
  /** A change the human asked for: its refusal is shown and the list reloads; says whether it went through. */
  const change = async (request: Promise<CallResult<unknown>>) => {
    const r = await request;
    setRefused(r.ok ? "" : r.error);
    void load();
    return r.ok;
  };
  const forget = (id: number) => change(post(`/api/memory/facts/${id}/forget`, {}));
  const drop = (id: number) =>
    confirm(`Delete fact #${id} for good? Forget keeps it as history.`) &&
    change(request(`/api/memory/facts/${id}`, { method: "DELETE" }));
  const closeEdit = () => {
    setEdit(null);
    setClash(false);
    setDraft(null);
    setShowHistory(false);
  };
  const close = () => {
    setOpen(false);
    closeEdit();
    setRefused("");
  };
  useDismiss(open, box, close);
  useEffect(() => {
    if (p.ping) setOpen(true); // a bare /memory
  }, [p.ping]);

  /** Saves the draft over the note as it was when `base` was its hash; a 409 puts the slip up, not an error line. */
  const save = async (base: string | null) => {
    if (!edit || !url) return;
    const r = await request(url, jsonInit("PUT", { text: edit.text, base }));
    setClash(!r.ok && r.status === 409);
    setRefused(r.ok || r.status === 409 ? "" : r.error);
    void load();
    if (r.ok) closeEdit();
  };
  /** The note as the server has it now (undefined: it is gone); null when the server did not answer. */
  const now = async () => {
    const r = await request<MemoryBody>("/api/memory");
    if (!r.ok) setRefused(r.error);
    return r.ok ? r.body.files.find((f) => f.name === edit?.name) : null;
  };
  const reload = async () => {
    const f = await now();
    if (!edit || f === null) return;
    setDraft(edit.text);
    setEdit({ name: edit.name, text: f?.text ?? "", base: f?.hash ?? null });
    setClash(false);
    void load();
  };
  const overwrite = async () => {
    const f = await now();
    if (f !== null) await save(f?.hash ?? null);
  };
  const remove = async () => {
    if (
      edit &&
      url &&
      confirm(`Delete ${edit.name}? The agents will forget it.`) &&
      (await change(request(`${url}?base=${edit.base ?? ""}`, { method: "DELETE" })))
    )
      closeEdit();
  };
  const restore = async (v: NoteVersion) => {
    if (!edit || !url) return;
    if (
      v.before === null &&
      !confirm(`${edit.name} did not exist before this version: restoring deletes it.`)
    )
      return;
    if (await change(post(`${url}/restore`, { n: v.n }))) closeEdit();
  };

  return (
    <div className="pop" ref={box}>
      <button
        type="button"
        className="ib named"
        title="What the agents remember"
        aria-label="Agent memory"
        aria-expanded={open}
        onClick={() => {
          if (open) return close();
          setOpen(true);
        }}
      >
        <Icon name="book-open" />
        <span>Memory</span>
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
              {draft !== null && (
                <>
                  <small>Your draft, from before the reload:</small>
                  <pre className="memory-draft">{draft}</pre>
                </>
              )}
              {clash && (
                <div className="ask" role="alert">
                  <div className="ask-title">An agent changed this note after you opened it</div>
                  <div className="ask-row">
                    <button type="button" className="primary" onClick={reload}>
                      Reload, keep my draft beside it
                    </button>
                    <button type="button" onClick={overwrite}>
                      Save mine over it
                    </button>
                  </div>
                </div>
              )}
              <div>
                <button type="button" onClick={closeEdit}>
                  Back
                </button>
                <button
                  type="button"
                  aria-pressed={showHistory}
                  onClick={() => setShowHistory(!showHistory)}
                >
                  History
                </button>
                <button type="button" onClick={remove}>
                  Delete
                </button>
                <button type="button" className="primary" onClick={() => save(edit.base)}>
                  Save
                </button>
              </div>
              {showHistory && (
                <ul className="memory-history">
                  {history.loading && <li className="none">Loading…</li>}
                  {history.data?.length === 0 && <li className="none">No versions yet.</li>}
                  {history.data?.map((v) => {
                    const lines = lineDiff(v.before, v.after);
                    const added = lines.filter((l) => l.sign === "+").length;
                    return (
                      <li key={v.n}>
                        <small title={new Date(v.at * 1000).toLocaleString()}>
                          {timeAgo(v.at)} · {v.by}
                          {v.before === null && " · created"}
                          {v.after === null && " · deleted"}
                        </small>
                        <small className="chip">
                          +{added} −{lines.length - added}
                        </small>
                        <button type="button" onClick={() => restore(v)}>
                          Restore before this
                        </button>
                        <pre>
                          {lines.map((l, i) => (
                            // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat, and the list never reorders
                            <span key={i} className={l.sign === "+" ? "add" : "del"}>
                              {l.sign} {l.text}
                              {"\n"}
                            </span>
                          ))}
                        </pre>
                      </li>
                    );
                  })}
                </ul>
              )}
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
                  {f.briefed > 0 && (
                    <small
                      className="pills"
                      title="the briefs it was in, and how the gate answered the work after each"
                    >
                      <span className="chip">briefed {f.briefed}</span>
                      {f.passed > 0 && <span className="chip ok">passed {f.passed}</span>}
                      {f.rejected > 0 && <span className="chip bad">rejected {f.rejected}</span>}
                    </small>
                  )}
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
                  <button
                    type="button"
                    onClick={() => setEdit({ name: f.name, text: f.text, base: f.hash })}
                  >
                    <span>{f.name}</span>
                    <small>{about(f.text)}</small>
                    <time>{timeAgo(f.updated)}</time>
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
