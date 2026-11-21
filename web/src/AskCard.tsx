import { useEffect, useRef, useState } from "react";

/** Gate slip: where the human signs off. Live it is one line (what + Approve/Reject); "details"
 *  opens the agent's output and - for spec/plan - an editor whose JSON is sent as `output` and
 *  replaces the agent's version. A spec's open questions show as choices, the recommended one
 *  picked; a different pick goes out as the question's `answer`. The decision is a two-option
 *  picker (click, or ↑↓ + Enter when it has focus); Reject asks what to change (Enter sends,
 *  Esc goes back). In the transcript it is just the record. */
type Question = { question: string; options: string[]; recommended: number; answer?: string };
/** The `data` of a done or bugs gate: screenshots QA took of the running app; `note` = the
 *  acceptance criterion a screenshot is the proof of, when it is one. */
type Shots = { feature: string; shots: { name: string; note: string }[] };
const TITLE: Record<string, string> = {
  spec: "Spec ready",
  plan: "Plan ready",
  change: "Change ready to merge",
  bugs: "Bugs found: confirm classification",
  done: "All passed: deploy?",
};

export default function AskCard(p: {
  gate: string;
  fid?: string; // shown when the slip is docked for a feature other than the open one
  text: string;
  data?: object | null;
  live: boolean;
  onDecide: (approved: boolean, reason: string, output?: object) => void;
}) {
  const [reason, setReason] = useState("");
  const qs: Question[] = p.gate === "spec" ? ((p.data as { questions?: Question[] } | null)?.questions ?? []) : [];
  const seen = p.gate === "done" || p.gate === "bugs" ? (p.data as Shots | null) : null;
  const editable = p.gate === "spec" || p.gate === "plan";
  const [picked, setPicked] = useState(() => qs.map((q) => (q.answer ? Math.max(q.options.indexOf(q.answer), 0) : q.recommended)));
  const [cur, setCur] = useState(0); // 0 Approve, 1 Reject
  const [rejecting, setRejecting] = useState(false);
  const picks = useRef<HTMLUListElement>(null);
  // a new gate takes focus unless the human is mid-sentence in the composer
  useEffect(() => {
    if (p.live && !document.querySelector<HTMLInputElement>("input.req")?.value) picks.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [done, setDone] = useState<null | boolean>(null);
  const [open, setOpen] = useState(!p.live);
  const [edit, setEdit] = useState<string | null>(null); // null = not editing
  const off = done !== null || !p.live;
  const parsed = (() => {
    if (edit === null) return undefined;
    try {
      return JSON.parse(edit) as object;
    } catch {
      return null; // invalid JSON
    }
  })();
  const go = (a: boolean) => {
    setDone(a);
    const answered = picked.some((x, i) => x !== qs[i].recommended)
      ? { ...p.data, questions: qs.map((q, i) => ({ ...q, answer: q.options[picked[i]] })) }
      : undefined;
    p.onDecide(a, a ? "" : reason.trim(), a ? (parsed ?? answered) : undefined);
  };
  const choose = (i: number) => (i === 0 ? parsed !== null && go(true) : setRejecting(true));
  const options = [edit !== null ? "Approve edited" : "Approve", "Reject"];
  return (
    <div className={"ask" + (off ? " off" : "")}>
      <div className="ask-title">
        <span>
          <span className="ask-gate">{p.fid ? p.fid + " · " : ""}{p.gate}</span>
          {TITLE[p.gate] ?? "Your decision is needed"}
        </span>
        {done !== null ? (
          <span className="ask-stamp">{done ? "Approved" : "Rejected"}</span>
        ) : (
          !off && <button className="edit" onClick={() => setOpen(!open)}>{open ? "less" : "details"}</button>
        )}
      </div>
      {open && (edit === null ? (
        <pre className="ask-text">{p.text}</pre>
      ) : (
        <textarea className={"ask-edit" + (parsed === null ? " bad" : "")} value={edit} onChange={(e) => setEdit(e.target.value)} />
      ))}
      {parsed === null && <div className="ask-err">Not valid JSON. Fix it or discard the edits.</div>}
      {open && seen && (
        <div className="ask-shots">
          {seen.shots.map((s) => {
            const src = `/api/features/${seen.feature}/shots/${s.name}`;
            return (
              <a key={s.name} href={src} target="_blank" rel="noreferrer" title="Open the screenshot">
                <img src={src} alt={s.note || s.name} loading="lazy" />
                <span>{s.note || s.name}</span>
              </a>
            );
          })}
        </div>
      )}
      {open && !off && p.data && editable && (
        <div className="ask-row">
          <button className="edit" onClick={() => setEdit(edit === null ? JSON.stringify(p.data, null, 2) : null)}>
            {edit === null ? "Edit" : "Discard edits"}
          </button>
        </div>
      )}
      {!off && qs.length > 0 && (
        <ol className="ask-qs">
          {qs.map((q, i) => (
            <li key={i}>
              <span>{q.question}</span>
              <span className="ask-opts" role="radiogroup" aria-label={q.question}>
                {q.options.map((o, j) => (
                  <button key={j} role="radio" aria-checked={picked[i] === j} className={j === q.recommended ? "rec" : ""}
                    title={j === q.recommended ? "Recommended" : undefined} onClick={() => setPicked(picked.map((x, k) => (k === i ? j : x)))}>
                    {o}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ol>
      )}
      {!off && (rejecting ? (
        <input
          autoFocus
          className="ask-reject"
          placeholder="What should change? (Enter sends, Esc back)"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && reason.trim()) go(false);
            if (e.key === "Escape") { setRejecting(false); setTimeout(() => picks.current?.focus()); }
          }}
        />
      ) : (
        <ul
          className="picks"
          role="listbox"
          tabIndex={0}
          ref={picks}
          aria-label="Decision"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setCur(1 - cur); }
            if (e.key === "Enter") { e.preventDefault(); choose(cur); }
          }}
        >
          {options.map((o, i) => (
            <li key={o} role="option" aria-selected={i === cur} className={i === cur ? "cur" : ""}
              onMouseEnter={() => setCur(i)} onMouseDown={(e) => { e.preventDefault(); choose(i); }}>
              <b>{o}</b>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}
