import { useCallback, useEffect, useState } from "react";
import type { ChangeBody, ChangeDiffBody, ChannelMsg, SlipMsg } from "../../../src/core/wire.ts";
import { call } from "../api.ts";
import { diffLines } from "../blocks.ts";
import { Path } from "../blocks/Frame.tsx";
import {
  type Change,
  changeSlip,
  fileNotes,
  follow,
  inOrder,
  type LineNote,
  lineNotesText,
  Loader,
  numbered,
  type Row,
  spotOf,
  totals,
  touches,
} from "../changes.ts";
import type { Draft } from "../compose.ts";
import { slipId } from "../slips.ts";
import { checkText } from "../fmt.ts";
import ChangeDiff, { type Shown } from "./ChangeDiff.tsx";
import Icon from "./Icon.tsx";
import "../styles/changes.css";

/** The notes on lines written in each chat and not sent: kept while the page lives, for the tab picked again. */
const drafts = new Map<string, LineNote[]>();
const NONE: LineNote[] = [];

/** The Changes pane: the open chat's change, what its developer has written since a human last looked: its files with
 *  the lines each gained and lost, what the checks said, what keeps it for a human. A click on a file shows its diff under
 *  the list. A change whose slip is up says so, and the line leads to the slip, the one place that answers it. The change is
 *  asked again when the chat changes, when its turn starts or ends, when its slip comes or goes, and after a file is
 *  written (at most one request in 500 ms). `file`: the file whose diff is open (null: the human shut it; none yet: the
 *  first is). A click on a line of the diff writes a note there; `onSend` takes them all to the developer as one message,
 *  which leaves the change as it is, where the slip's "Ask for changes" puts the files back. */
export default function ChangesPane(p: {
  chat: string;
  subscribe: (fn: (m: ChannelMsg) => void) => () => void;
  slips: readonly SlipMsg[];
  onOpenSlip: (id: string, chat: string) => void;
  file: string | null | undefined;
  onFile: (file: string | null) => void;
  onSend: (draft: Draft) => void;
}) {
  const { chat, file } = p;
  const slip = changeSlip(p.slips, p.chat); // undefined: the slip has not reached the page yet
  const [change, setChange] = useState<Change | null | undefined>(undefined); // undefined: not answered yet
  const [shown, setShown] = useState<Shown | null>(null);
  const [why, setWhy] = useState(""); // why the last ask failed; the next change that comes clears it
  const [, redraw] = useState(0);
  const keep = useCallback(
    (next: (now: LineNote[]) => LineNote[]) => {
      drafts.set(chat, next(drafts.get(chat) ?? NONE));
      redraw((n) => n + 1);
    },
    [chat],
  );

  useEffect(() => {
    setChange(undefined);
    setWhy("");
    const loader = new Loader<Change | null>(
      async () => {
        const r = await call<ChangeBody>(`/api/changes?chat=${encodeURIComponent(p.chat)}`);
        if (!r.ok) throw new Error(r.error);
        return r.body.change;
      },
      (c) => {
        setWhy("");
        setChange(c);
      },
      setWhy,
    );
    loader.poke();
    const off = p.subscribe((m) => {
      if (touches(m, p.chat)) loader.poke();
    });
    return () => {
      off();
      loader.stop();
    };
  }, [p.chat, p.subscribe]);

  // the open file is one of the change's files (a change that was decided, or a file written back, takes it away)
  const files = change?.files ?? [];
  const mine = files.find((f) => f.file === file)?.file;
  const open = mine ?? (file === null ? "" : (files[0]?.file ?? ""));
  const note = useCallback(
    (row: Row, place: number) => {
      const at = (n: LineNote) => n.file === open && !n.gone && spotOf(n) === spotOf(row);
      const has = (drafts.get(chat) ?? NONE).find(at);
      if (has) return document.getElementById(`note-${has.id}`)?.focus();
      const { side, n, t } = row;
      const fresh = {
        id: crypto.randomUUID(),
        file: open,
        side,
        n,
        at: place,
        quote: t.slice(1),
        text: "",
      };
      keep((now) => [...now.filter((x) => x.text.trim() !== ""), fresh]); // one left empty makes room
    },
    [chat, open, keep],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the diff is read again whenever the change is
  useEffect(() => {
    if (open === "") return setShown(null);
    let stale = false;
    const query = `chat=${encodeURIComponent(p.chat)}&file=${encodeURIComponent(open)}`;
    call<ChangeDiffBody>(`/api/changes/diff?${query}`).then((r) => {
      if (stale) return;
      const rows = r.ok ? numbered(diffLines(r.body.diff)) : [];
      if (r.ok) keep((now) => follow(now, open, rows));
      setShown({ file: open, body: r.ok ? r.body : null, rows, why: r.ok ? "" : r.error });
    });
    return () => {
      stale = true;
    };
  }, [p.chat, open, change]);

  const notes = inOrder(
    drafts.get(chat) ?? NONE,
    files.map((f) => f.file),
  );
  const written = notes.filter((n) => n.text.trim() !== "");
  const drop = (id: string) => keep((now) => now.filter((n) => n.id !== id));
  const send = () => {
    if (written.length === 0) return;
    keep(() => []);
    p.onSend({ text: lineNotesText(written), images: [] });
  };
  const unsent = change !== undefined && notes.length > 0 && (
    <Unsent
      lost={notes.filter((n) => n.gone || !files.some((f) => f.file === n.file))}
      written={written.length}
      onDrop={drop}
      onDiscard={() => {
        if (written.length === 0 || confirm("Throw these notes away?")) keep(() => []);
      }}
      onSend={send}
    />
  );
  if (!change)
    return (
      <>
        <div className="changes">
          <p className="work-none" role="status">
            {change === null ? "No changes yet." : why || "Loading…"}
          </p>
        </div>
        {unsent}
      </>
    );
  const sum = totals(change.files);
  return (
    <>
      <div className="changes">
        {change.waiting && slip && (
          <ul className="needs">
            <li>
              <button type="button" onClick={() => p.onOpenSlip(slipId(slip), p.chat)}>
                <i className="need-dot" aria-hidden />
                <span>This change waits for your answer</span>
                <small>Open its slip in the chat</small>
              </button>
            </li>
          </ul>
        )}
        <section aria-labelledby="ch-files">
          <h2 id="ch-files">
            Files<small>{change.files.length}</small>
            <small className="ch-sum">
              <span className="add">+{sum.added}</span> <span className="del">−{sum.removed}</span>
            </small>
          </h2>
          <ul className="cfiles">
            {change.files.map((f) => {
              const marks = fileNotes(f);
              const mineHere = notes.filter((n) => n.file === f.file).length;
              return (
                <li key={f.file}>
                  <button
                    type="button"
                    aria-pressed={open === f.file}
                    title={[f.file, ...marks.map((n) => n.title)].join("\n")}
                    onClick={() => p.onFile(open === f.file ? null : f.file)}
                  >
                    <span className="cf-name">
                      <Path path={f.file} />
                      {marks.map((n) => (
                        <small key={n.word} className="cf-note">
                          {n.word}
                        </small>
                      ))}
                      {mineHere > 0 && (
                        <small className="cf-mine">
                          {mineHere} {mineHere === 1 ? "note" : "notes"}
                        </small>
                      )}
                    </span>
                    <span className="cf-n">
                      <span className="add">+{f.added}</span>{" "}
                      <span className="del">−{f.removed}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {open !== "" && shown?.file === open && (
            <>
              {notes.length === 0 && shown.rows.length > 0 && (
                <p className="work-none">Click a line to write a note on it for the agent.</p>
              )}
              <ChangeDiff
                key={open}
                shown={shown}
                notes={notes}
                onNote={note}
                onText={(id, text) =>
                  keep((now) => now.map((n) => (n.id === id ? { ...n, text } : n)))
                }
                onDrop={drop}
                onSend={send}
              />
            </>
          )}
        </section>
        <section aria-labelledby="ch-checks">
          <h2 id="ch-checks">Checks</h2>
          {change.checks.length === 0 ? (
            <p className="work-none">No check has run on this change yet.</p>
          ) : (
            <ul className="cchecks">
              {change.checks.map((c) => (
                <li key={c.name} className={c.ok === true ? "ok" : c.ok === false ? "bad" : ""}>
                  <Icon
                    name={c.ok === true ? "circle-check" : c.ok === false ? "circle-x" : "circle"}
                  />
                  {checkText(c)}
                </li>
              ))}
            </ul>
          )}
        </section>
        {change.held.length > 0 && (
          <section aria-labelledby="ch-held">
            <h2 id="ch-held">Held for a human</h2>
            <ul className="cnotes">
              {change.held.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </section>
        )}
        {change.hints.length > 0 && (
          <section aria-labelledby="ch-hints">
            <h2 id="ch-hints">Also worth a look</h2>
            <ul className="cnotes">
              {change.hints.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </section>
        )}
      </div>
      {unsent}
    </>
  );
}

/** Under the pane while notes wait: those whose line is no longer in the change (approved, sent back or written over since),
 *  and what to do with all of them. */
function Unsent(p: {
  lost: readonly LineNote[];
  written: number;
  onDrop: (id: string) => void;
  onDiscard: () => void;
  onSend: () => void;
}) {
  return (
    <div className="ch-unsent">
      {p.lost.length > 0 && (
        <>
          <p>These lines are no longer in the change. Their notes can still be sent.</p>
          <ul>
            {p.lost.map((n) => (
              <li key={n.id}>
                <span>
                  <small>
                    {n.file}, line {n.n}
                  </small>
                  {n.text}
                </span>
                <button
                  type="button"
                  className="ib"
                  title="Delete this note"
                  aria-label={`Delete the note on line ${n.n} of ${n.file}`}
                  onClick={() => p.onDrop(n.id)}
                >
                  <Icon name="x" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="cv-send">
        <b>{p.written === 1 ? "1 note to send" : `${p.written} notes to send`}</b>
        <button type="button" onClick={p.onDiscard}>
          Discard
        </button>
        <button
          type="button"
          className="primary"
          disabled={p.written === 0}
          title="Ctrl+Enter in a note"
          onClick={p.onSend}
        >
          Send to the agent
        </button>
      </div>
    </div>
  );
}
