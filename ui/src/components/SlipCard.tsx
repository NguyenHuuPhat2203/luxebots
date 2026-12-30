import { useEffect, useId, useRef, useState } from "react";
import type { ChangeData, SlipMessage, SpecData } from "../../../src/core/wire.ts";
import {
  type Answer,
  type Choice,
  takesFocus,
  changeOf,
  checksNote,
  choices,
  criteriaOf,
  oneLine,
  planOf,
  reasonHint,
  reasonRequired,
  slipId,
  slipTitle,
  toolOf,
} from "../slips.ts";
import { useOpenChangedFile } from "../blocks/Frame.tsx";
import { fileNotes } from "../change_view.ts";
import { checkText } from "../format.ts";
import Face from "./Face.tsx";
import { GateShots, shotsOf } from "./GateRecord.tsx";

/** What the checks said of a change and what keeps it for a human, in words. */
const changeNote = (d: ChangeData) =>
  [checksNote(d), ...(d.held.length > 0 ? [`Held for you: ${d.held.join("; ")}.`] : [])].join(" ");

/** What a chat's developer left since the last approval: the files with their lines, the state of the checks. A file opens its diff in the Changes pane, where its lines take notes. */
function ChangeBody({ slip }: { slip: SlipMessage }) {
  const d = changeOf(slip);
  const open = useOpenChangedFile();
  if (!d) return null;
  return (
    <div className="ask-body">
      <ul className="ask-files">
        {d.files.map((f) => (
          <li key={f.file}>
            <button type="button" title="See what changed in it" onClick={() => open(f.file)}>
              {f.file}
              {fileNotes(f).map((n) => (
                <small key={n.word} className="ask-note" title={n.title}>
                  {n.word}
                </small>
              ))}
            </button>
            <span>
              +{f.added} −{f.removed}
            </span>
          </li>
        ))}
      </ul>
      {d.checks.length > 0 && (
        <div className="ask-checks">
          {d.checks.map((c) => (
            <span key={c.name} data-ok={String(c.ok)}>
              {checkText(c)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** What a spec asks for or what a plan gives to whom, in short; the details hold the rest. */
function PaperBody({ slip }: { slip: SlipMessage }) {
  const tasks = planOf(slip);
  const criteria = criteriaOf(slip);
  if (!tasks.length && !criteria.length) return null;
  return (
    <ol className={tasks.length ? "ask-plan" : "ask-plan criteria"}>
      {tasks.map((t) => (
        <li key={t.id}>
          <Face name={t.role} size={36} />
          <span>{t.text}</span>
        </li>
      ))}
      {criteria.map((c) => (
        <li key={c}>{c}</li>
      ))}
    </ol>
  );
}

/** The call a chat's developer waits to make: the tool and the first line of what it would do. */
function ToolBody({ slip }: { slip: SlipMessage }) {
  const d = toolOf(slip);
  if (!d) return null;
  return (
    <div className="ask-body">
      <div className="ask-call" title={d.detail}>
        <span className="ask-sub">{d.tool}</span> {oneLine(d.detail).line}
      </div>
    </div>
  );
}

/** A slip waiting for the human: a feature's gate, what a chat's developer changed, or a tool call waiting to run. It is
 *  one line (what + the choices); "details" opens the whole text and - for a spec or plan gate - an editor whose JSON is
 *  sent as `output` and replaces the agent's version. A spec's open questions show as choices, the recommended one picked;
 *  a different pick goes out as the question's `answer`. A change shows its files, what is held and its checks; a tool
 *  call its tool and what it would do, with "approve this tool for this chat" beside Approve. The decision is a picker
 *  (click, or ↑↓ + Enter when it has focus); the no (Reject, or Deny for a call) asks what to change (Enter sends, Esc
 *  goes back; a Deny may say nothing). The slip is stamped only once the server took the answer: when it refuses
 *  (`onAnswer` answers the server's reason) the slip shows that reason and the editor stays open as it was, to correct and
 *  send again. In the transcript a gate is a GateRecord. */
export default function SlipCard(p: {
  slip: SlipMessage;
  composerHasText: boolean; // the human has text in the composer
  fid?: string; // the feature the head names (`headFeature`): a gate docked from another chat's feature
  /** Says the card is being answered (`true`) or no longer is: a card being answered keeps the dock (`frontOf`). */
  onAnswering: (slipId: string, answering: boolean) => void;
  /** Resolves null when the server took the answer, else the reason it refused. */
  onAnswer: (a: Answer) => Promise<string | null>;
}) {
  const { slip } = p;
  const [reason, setReason] = useState("");
  const qs = slip.gate === "spec" ? ((slip.data as SpecData | null)?.questions ?? []) : [];
  const seen = shotsOf(slip.gate, slip.data);
  const editable = slip.kind === "gate" && (slip.gate === "spec" || slip.gate === "plan");
  const [picked, setPicked] = useState(() =>
    qs.map((q) => (q.answer ? Math.max(q.options.indexOf(q.answer), 0) : q.recommended)),
  );
  const [cur, setCur] = useState(0); // the choice the picker is on
  const [rejecting, setRejecting] = useState(false);
  const picks = useRef<HTMLUListElement>(null);
  const id = useId();
  // a new slip takes focus unless the human is mid-sentence in the composer, or it is a tool call (its keys are the
  // composer's: Ctrl+Enter, Esc, a message; the listbox would take them) (read once, as the slip opens)
  // biome-ignore lint/correctness/useExhaustiveDependencies: on purpose: a slip that is open never steals the focus later
  useEffect(() => {
    if (takesFocus(slip.kind, p.composerHasText)) picks.current?.focus();
  }, []);
  const [done, setDone] = useState<null | boolean>(null);
  const [sending, setSending] = useState(false); // the answer is on its way: a second click waits
  const [refused, setRefused] = useState(""); // why the server kept the last answer, until the next try
  // While the human answers it (the reject box is open, or an answer is on its way) it asks to keep the dock, so a
  // tool call that comes up does not unmount it with its typed reason; it lets go when done or unmounted.
  const answeringNow = rejecting || sending;
  const { onAnswering } = p;
  const slipRef = slipId(slip);
  useEffect(() => {
    if (!answeringNow) return;
    onAnswering(slipRef, true);
    return () => onAnswering(slipRef, false);
  }, [answeringNow, slipRef, onAnswering]);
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
  const tool = toolOf(slip);
  const change = changeOf(slip);
  const long = tool ? oneLine(tool.detail).more : false;
  const options = choices(slip, edit !== null);
  const go = async (approved: boolean, way: Pick<Choice, "scope" | "to"> = {}) => {
    if (sending) return;
    const answered = picked.some((x, i) => x !== qs[i].recommended)
      ? { ...slip.data, questions: qs.map((q, i) => ({ ...q, answer: q.options[picked[i]] })) }
      : undefined;
    setRefused("");
    setSending(true);
    const error = await p.onAnswer({
      approved,
      reason: approved ? "" : reason.trim(),
      output: approved ? (parsed ?? answered) : undefined,
      scope: way.scope,
      to: way.to,
    });
    setSending(false);
    if (error === null) setDone(approved);
    else setRefused(error);
  };
  const choose = (i: number) => {
    const c = options[i];
    if (!c.approve) setRejecting(true);
    else if (parsed !== null) go(true, c);
  };
  return (
    <div className={`ask${done !== null ? " off" : ""}`} aria-busy={sending}>
      <div className="ask-title">
        <h2>{slipTitle(slip)}</h2>
        {p.fid && <small>{p.fid}</small>}
        {done !== null ? (
          <span className="ask-stamp">{done ? "Approved" : tool ? "Denied" : "Rejected"}</span>
        ) : (
          (slip.kind !== "tool" || long) && (
            <button type="button" className="edit" onClick={() => setOpen(!open)}>
              {open ? "Less" : "Details"}
            </button>
          )
        )}
      </div>
      {!open && <PaperBody slip={slip} />}
      {slip.kind === "change" && <ChangeBody slip={slip} />}
      {tool && <ToolBody slip={slip} />}
      {open &&
        (edit === null ? (
          <pre className="ask-text">{tool ? tool.detail : slip.text}</pre>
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
      {open && done === null && slip.data && editable && (
        <div className="ask-row">
          <button
            type="button"
            className="edit"
            onClick={() => setEdit(edit === null ? JSON.stringify(slip.data, null, 2) : null)}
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
      {(change || done === null) && (
        <div className="ask-foot">
          {change && !rejecting && <p className="ask-sub">{changeNote(change)}</p>}
          {done === null &&
            (rejecting ? (
              <input
                // biome-ignore lint/a11y/noAutofocus: the box opens on the human's no and its one field takes focus
                autoFocus
                className="ask-reject"
                placeholder={reasonHint(slip)}
                aria-label={tool ? "Why deny it" : "What should change"}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (reason.trim() || !reasonRequired(slip))) go(false);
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
                aria-orientation="horizontal"
                aria-activedescendant={`${id}-${cur}`}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" || e.key === "ArrowRight") {
                    e.preventDefault();
                    setCur((cur + 1) % options.length);
                  }
                  if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
                    e.preventDefault();
                    setCur((cur + options.length - 1) % options.length);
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
                    key={o.label}
                    id={`${id}-${i}`}
                    // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option of that listbox
                    role="option"
                    aria-selected={i === cur}
                    className={i === cur ? "cur" : undefined}
                    data-main={i === 0 ? "" : undefined}
                    onMouseEnter={() => setCur(i)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      choose(i);
                    }}
                  >
                    {o.label}
                  </li>
                ))}
              </ul>
            ))}
        </div>
      )}
    </div>
  );
}
