import { useEffect, useMemo, useState } from "react";
import type { ChangeBody, ChangeDiffBody, ChannelMsg, SlipMsg } from "../../../src/core/wire.ts";
import { call } from "../api.ts";
import { clipDiff, diffLines, moreHead } from "../blocks.ts";
import { Path } from "../blocks/Frame.tsx";
import { type Change, changeSlip, fileNotes, Loader, totals, touches } from "../changes.ts";
import { slipId } from "../slips.ts";
import { checkText } from "../fmt.ts";
import Icon from "./Icon.tsx";
import "../styles/changes.css";

const DIFF = 40; // diff lines before the fold, in at most 8 hunks, as in the transcript

/** The file open in each chat's Changes pane, kept while the page lives: the tab picked again opens it again. Null: the
 *  human shut it; none yet: the first file is open. */
const opened = new Map<string, string | null>();

/** What the diff of the open file is: its body, or why there is none. */
type Shown = { file: string; body: ChangeDiffBody | null; why: string };

/** One file's diff, drawn with the transcript's own diff lines (`diffLines`, `clipDiff`). */
function Diff({ shown }: { shown: Shown }) {
  const [more, setMore] = useState(false);
  const { body } = shown;
  const all = useMemo(() => (body && !body.binary ? diffLines(body.diff) : []), [body]);
  if (body === null) return <p className="work-none">{shown.why}</p>;
  if (body.binary) return <p className="work-none">A binary file: there is no text to show.</p>;
  const note = body.endings && <p className="work-none">{body.endings}</p>;
  if (all.length === 0) return note || <p className="work-none">No line of text changed.</p>;
  const lines = more ? all : clipDiff(all, DIFF).shown;
  return (
    <div className="cdiff">
      {note}
      {lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines of a diff repeat; their place is their identity
        <div key={i} className={`ln d-${l.k}`}>
          {l.t || " "}
        </div>
      ))}
      {lines.length < all.length && (
        <button type="button" className="cmore" onClick={() => setMore(true)}>
          {moreHead(all.length - lines.length)}
        </button>
      )}
      {body.truncated && (
        <p className="work-none">
          The diff is cut here: the file has more lines than the pane shows.
        </p>
      )}
    </div>
  );
}

/** The Changes pane: the open chat's change, what its developer has written since a human last looked: its files with
 *  the lines each gained and lost, what the checks said, what keeps it for a human. A click on a file shows its diff under
 *  the list. A change whose slip is up says so, and the line leads to the slip, the one place that answers it. The change is
 *  asked again when the chat changes, when its turn starts or ends, when its slip comes or goes, and after a file is
 *  written (at most one request in 500 ms). */
export default function ChangesPane(p: {
  chat: string;
  subscribe: (fn: (m: ChannelMsg) => void) => () => void;
  slips: readonly SlipMsg[];
  onOpenSlip: (id: string, chat: string) => void;
}) {
  const slip = changeSlip(p.slips, p.chat); // undefined: the slip has not reached the page yet
  const [change, setChange] = useState<Change | null | undefined>(undefined); // undefined: not answered yet
  const [file, setFile] = useState(() => opened.get(p.chat));
  const [shown, setShown] = useState<Shown | null>(null);
  const [why, setWhy] = useState(""); // why the last ask failed; the next change that comes clears it
  const pick = (f: string | null) => {
    opened.set(p.chat, f);
    setFile(f);
  };

  useEffect(() => {
    setChange(undefined);
    setWhy("");
    setFile(opened.get(p.chat));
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: the diff is read again whenever the change is
  useEffect(() => {
    if (open === "") return setShown(null);
    let stale = false;
    const query = `chat=${encodeURIComponent(p.chat)}&file=${encodeURIComponent(open)}`;
    call<ChangeDiffBody>(`/api/changes/diff?${query}`).then((r) => {
      if (!stale) setShown({ file: open, body: r.ok ? r.body : null, why: r.ok ? "" : r.error });
    });
    return () => {
      stale = true;
    };
  }, [p.chat, open, change]);

  if (change === undefined)
    return (
      <div className="changes">
        <p className="work-none" role="status">
          {why || "Loading…"}
        </p>
      </div>
    );
  if (change === null)
    return (
      <div className="changes">
        <p className="work-none">No changes yet.</p>
      </div>
    );
  const sum = totals(change.files);
  return (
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
            const notes = fileNotes(f);
            return (
              <li key={f.file}>
                <button
                  type="button"
                  aria-pressed={open === f.file}
                  title={[f.file, ...notes.map((n) => n.title)].join("\n")}
                  onClick={() => pick(open === f.file ? null : f.file)}
                >
                  <span className="cf-name">
                    <Path path={f.file} />
                    {notes.map((n) => (
                      <small key={n.word} className="cf-note">
                        {n.word}
                      </small>
                    ))}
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
        {open !== "" && shown?.file === open && <Diff key={open} shown={shown} />}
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
  );
}
