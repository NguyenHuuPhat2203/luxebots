import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ChangeBody,
  ChangeDiffBody,
  ChannelMessage,
  SlipMessage,
} from "../../../src/core/wire.ts";
import { request, post } from "../api.ts";
import { diffLines } from "../blocks.ts";
import { Path, useOpenFile } from "../blocks/Frame.tsx";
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
  totals,
  touches,
} from "../change_view.ts";
import type { Draft } from "../composer.ts";
import { slipId } from "../slips.ts";
import { checkText } from "../format.ts";
import ChangeDiff, { type OpenDiff } from "./ChangeDiff.tsx";
import type { Rest } from "./GitPane.tsx";
import { useLineNotes } from "../useLineNotes.ts";
import Icon from "./Icon.tsx";
import UnsentNotes from "./UnsentNotes.tsx";
import "../styles/changes.css";

/** The notes on lines written in each chat and not sent: kept while the page lives, for the tab picked again. */
const drafts = new Map<string, LineNote[]>();

/** The Changes part of the Git pane (in a browser beside the desktop app a pane of its own): the open chat's change, what its developer has written since a human last looked: its files with
 *  the lines each gained and lost, what the checks said, what keeps it for a human. A click on a file shows its diff under
 *  the list. A change whose slip is up says so, and the line leads to the slip, the one place that answers it. The change is
 *  asked again when the chat changes, when its turn starts or ends, when its slip comes or goes, and after a file is
 *  written (at most one request in 500 ms). `file`: the file whose diff is open (null: the human shut it; none yet: the
 *  first is). A click on a line of the diff writes a note there; `onSend` takes them all to the developer as one message,
 *  which leaves the change as it is, where the slip's "Ask for changes" puts the files back.
 *  `rest`: what is not committed in the project's folder, folded under the change, or alone when there is none. */
export default function ChangesPane(p: {
  chat: string;
  /** what the notes on its lines are kept under: another project may have a chat of the same name */
  noted: string;
  subscribe: (fn: (m: ChannelMessage) => void) => () => void;
  slips: readonly SlipMessage[];
  onOpenSlip: (id: string, chat: string) => void;
  file: string | null | undefined;
  onFile: (file: string | null) => void;
  onSend: (draft: Draft) => void;
  rest: Rest | null;
}) {
  const { chat, file, rest } = p;
  const slip = changeSlip(p.slips, p.chat); // undefined: the slip has not reached the page yet
  const [change, setChange] = useState<Change | null | undefined>(undefined); // undefined: not answered yet
  const [shown, setShown] = useState<OpenDiff | null>(null);
  const [why, setWhy] = useState(""); // why the last ask failed; the next change that comes clears it
  const { keep, add, write, drop, ...line } = useLineNotes(drafts, p.noted);
  const openFile = useOpenFile();
  const reload = useRef(() => {});

  useEffect(() => {
    setChange(undefined);
    setWhy("");
    const loader = new Loader<Change | null>(
      async () => {
        const r = await request<ChangeBody>(`/api/changes?chat=${encodeURIComponent(p.chat)}`);
        if (!r.ok) throw new Error(r.error);
        return r.body.change;
      },
      (c) => {
        setWhy("");
        setChange(c);
      },
      setWhy,
    );
    reload.current = () => loader.poke();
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
  const note = useCallback((row: Row, at: number) => add(open, row, at), [add, open]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the diff is read again whenever the change is
  useEffect(() => {
    if (open === "") return setShown(null);
    let stale = false;
    const query = `chat=${encodeURIComponent(p.chat)}&file=${encodeURIComponent(open)}`;
    request<ChangeDiffBody>(`/api/changes/diff?${query}`).then((r) => {
      if (stale) return;
      const rows = r.ok ? numbered(diffLines(r.body.diff)) : [];
      if (r.ok) keep((now) => follow(now, open, rows));
      setShown({ file: open, body: r.ok ? r.body : null, rows, why: r.ok ? "" : r.error });
    });
    return () => {
      stale = true;
    };
  }, [p.chat, open, change]);

  const putBack = async () => {
    if (
      !confirm(
        `Put ${open} back as it was before the agent's change? What it holds now is lost, and a file the agent made is deleted.`,
      )
    )
      return;
    const r = await post("/api/changes/back", { chat, file: open });
    setWhy(r.ok ? "" : r.error);
    reload.current();
  };
  const notes = inOrder(
    line.notes,
    files.map((f) => f.file),
  );
  const written = notes.filter((n) => n.text.trim() !== "");
  const send = () => {
    if (written.length === 0) return;
    keep(() => []);
    p.onSend({ text: lineNotesText(written), images: [] });
  };
  const unsent = change !== undefined && notes.length > 0 && (
    <UnsentNotes
      where="the change"
      lost={notes.filter((n) => n.gone || !files.some((f) => f.file === n.file))}
      written={written.length}
      onDrop={drop}
      onDiscard={() => keep(() => [])}
      onSend={send}
    />
  );
  if (!change)
    return (
      <>
        <div className="changes">
          {change === null && rest ? (
            <section aria-labelledby="ch-left">
              <h2 id="ch-left">
                Not committed in your folder<small>{rest.files}</small>
              </h2>
              {rest.form}
            </section>
          ) : (
            <p className="work-none" role="status">
              {change === null ? "No changes yet." : why || "Loading…"}
            </p>
          )}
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
              <div className="ch-hint">
                {notes.length === 0 && shown.rows.length > 0 && (
                  <p className="work-none">Click a line to write a note on it for the agent.</p>
                )}
                <button type="button" className="ghost" onClick={() => void putBack()}>
                  <Icon name="rotate-ccw" />
                  Put this file back
                </button>
                {openFile && (
                  <button type="button" className="ghost" onClick={() => openFile({ file: open })}>
                    <Icon name="file" />
                    Whole file
                  </button>
                )}
              </div>
              {why && (
                <p className="work-none" role="alert">
                  {why}
                </p>
              )}
              <ChangeDiff
                key={open}
                shown={shown}
                notes={notes}
                onNote={note}
                onText={write}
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
        {rest && (
          <details className="ch-left">
            <summary>
              Not committed in your folder<small>{rest.files}</small>
            </summary>
            {rest.form}
          </details>
        )}
      </div>
      {unsent}
    </>
  );
}
