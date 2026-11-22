import { useEffect, useId, useRef, useState } from "react";
import type { SpecData } from "../../src/wire.ts";
import { GateHead, GateShots, shotsOf } from "./GateRecord";

/** Gate slip: where the human signs off. It is one line (what + Approve/Reject); "details"
 *  opens the agent's output and - for spec/plan - an editor whose JSON is sent as `output` and
 *  replaces the agent's version. A spec's open questions show as choices, the recommended one
 *  picked; a different pick goes out as the question's `answer`. The decision is a two-option
 *  picker (click, or ↑↓ + Enter when it has focus); Reject asks what to change (Enter sends,
 *  Esc goes back). The slip is stamped only once the server took the decision: when it refuses
 *  (`onDecide` answers the server's reason) the slip shows that reason and the editor stays open as it was, to correct and send again.
 *  In the transcript the gate is a GateRecord. */
export default function AskCard(p: {
  gate: string;
  fid?: string; // shown when the slip is docked for a feature other than the open one
  text: string;
  data?: object | null;
  composerBusy: boolean; // the human has text in the composer
  /** Resolves null when the server took the decision, else the reason it refused. */
  onDecide: (approved: boolean, reason: string, output?: object) => Promise<string | null>;
}) {
  const [reason, setReason] = useState("");
  const qs = p.gate === "spec" ? ((p.data as SpecData | null)?.questions ?? []) : [];
  const seen = shotsOf(p.gate, p.data);
  const editable = p.gate === "spec" || p.gate === "plan";
  const [picked, setPicked] = useState(() =>
    qs.map((q) => (q.answer ? Math.max(q.options.indexOf(q.answer), 0) : q.recommended)),
  );
  const [cur, setCur] = useState(0); // 0 Approve, 1 Reject
  const [rejecting, setRejecting] = useState(false);
  const picks = useRef<HTMLUListElement>(null);
  const id = useId();
  // a new gate takes focus unless the human is mid-sentence in the composer (read once, as the slip opens)
  // biome-ignore lint/correctness/useExhaustiveDependencies: on purpose: a slip that is open never steals the focus later
  useEffect(() => {
    if (!p.composerBusy) picks.current?.focus();
  }, []);
  const [done, setDone] = useState<null | boolean>(null);
  const [sending, setSending] = useState(false); // the decision is on its way: a second click waits
  const [refused, setRefused] = useState(""); // why the server kept the last decision, until the next try
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<string | null>(null); // null = not editing
  const parsed = (() => {
    if (edit === null) return undefined;
    try {
      return JSON.parse(edit) as object;
    } catch {
      return null; // invalid JSON
    }
  })();
  const go = async (a: boolean) => {
    if (sending) return;
    const answered = picked.some((x, i) => x !== qs[i].recommended)
      ? { ...p.data, questions: qs.map((q, i) => ({ ...q, answer: q.options[picked[i]] })) }
      : undefined;
    setRefused("");
    setSending(true);
    const error = await p.onDecide(a, a ? "" : reason.trim(), a ? (parsed ?? answered) : undefined);
    setSending(false);
    if (error === null) setDone(a);
    else setRefused(error);
  };
  const choose = (i: number) => (i === 0 ? parsed !== null && go(true) : setRejecting(true));
  const options = [edit !== null ? "Approve edited" : "Approve", "Reject"];
  return (
    <div className={`ask${done !== null ? " off" : ""}`} aria-busy={sending}>
      <GateHead gate={p.gate} fid={p.fid}>
        {done !== null ? (
          <span className="ask-stamp">{done ? "Approved" : "Rejected"}</span>
        ) : (
          <button type="button" className="edit" onClick={() => setOpen(!open)}>
            {open ? "less" : "details"}
          </button>
        )}
      </GateHead>
      {open &&
        (edit === null ? (
          <pre className="ask-text">{p.text}</pre>
        ) : (
          <textarea
            className={`ask-edit${parsed === null ? " bad" : ""}`}
            value={edit}
            onChange={(e) => setEdit(e.target.value)}
            aria-label="Edited JSON"
          />
        ))}
      {parsed === null && (
        <div className="ask-err">Not valid JSON. Fix it or discard the edits.</div>
      )}
      {refused && (
        <div className="ask-err" role="alert">
          {refused}
        </div>
      )}
      {open && seen && <GateShots seen={seen} />}
      {open && done === null && p.data && editable && (
        <div className="ask-row">
          <button
            type="button"
            className="edit"
            onClick={() => setEdit(edit === null ? JSON.stringify(p.data, null, 2) : null)}
          >
            {edit === null ? "Edit" : "Discard edits"}
          </button>
        </div>
      )}
      {done === null && qs.length > 0 && (
        <ol className="ask-qs">
          {qs.map((q, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: questions have no id, and `picked` is kept by their place
            <li key={i}>
              <span>{q.question}</span>
              <span className="ask-opts" role="radiogroup" aria-label={q.question}>
                {q.options.map((o, j) => (
                  // biome-ignore lint/a11y/useSemanticElements: a styled toggle button; a native radio input would need its own look
                  <button
                    type="button"
                    // biome-ignore lint/suspicious/noArrayIndexKey: options are plain strings that can repeat, and `picked` holds their place
                    key={j}
                    role="radio"
                    aria-checked={picked[i] === j}
                    className={j === q.recommended ? "rec" : ""}
                    title={j === q.recommended ? "Recommended" : undefined}
                    onClick={() => setPicked(picked.map((x, k) => (k === i ? j : x)))}
                  >
                    {o}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ol>
      )}
      {done === null &&
        (rejecting ? (
          <input
            // biome-ignore lint/a11y/noAutofocus: the box opens on the human's Reject and its one field takes focus
            autoFocus
            className="ask-reject"
            placeholder="What should change? (Enter sends, Esc back)"
            aria-label="What should change"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && reason.trim()) go(false);
              if (e.key === "Escape") {
                e.preventDefault();
                setRejecting(false);
                setTimeout(() => picks.current?.focus());
              }
            }}
          />
        ) : (
          <ul
            className="picks"
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the listbox pattern on a list: this list's own onKeyDown moves the choice
            role="listbox"
            tabIndex={0}
            ref={picks}
            aria-label="Decision"
            aria-activedescendant={`${id}-${cur}`}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setCur(1 - cur);
              }
              if (e.key === "Enter") {
                e.preventDefault();
                choose(cur);
              }
            }}
          >
            {options.map((o, i) => (
              // biome-ignore lint/a11y/useFocusableInteractive: options are not tab stops, the listbox's keys choose
              <li
                key={o}
                id={`${id}-${i}`}
                // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option of that listbox
                role="option"
                aria-selected={i === cur}
                className={i === cur ? "cur" : ""}
                onMouseEnter={() => setCur(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(i);
                }}
              >
                <b>{o}</b>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
