import { type ReactNode, useState } from "react";
import { useClock, useRepoRoot } from "../blocks/Frame";
import { roleName } from "../format";
import { type Act, actsOn, agentCells, type JobRow } from "../job_rows";
import Face from "./Face";

/** What the human did to a row: null when the server took it, else its reason. `text` is empty for a stop. */
export type OnAct = (row: JobRow, act: Act, text: string) => Promise<string | null>;

const LABEL: Record<Act, string> = { stop: "Stop", steer: "Steer", revive: "Revive" };
const PROMPT: Record<Exclude<Act, "stop">, string> = {
  steer: "Tell it something",
  revive: "What should it do next",
};

/** What a row says when the agent does nothing now. */
const RUN_STATE_LABEL: Record<JobRow["status"], string> = {
  running: "Working",
  done: "Finished",
  failed: "Failed",
  stopped: "Stopped",
};

/** Agents as people: the chat's developer, each of its subagents and each agent of its features (`agentsOf`), with a face,
 *  what each does on one line and how long; tools, requests, tokens and context are in the row's tooltip. A row jumps to
 *  its place in the transcript (`onPick`). With `onAct` (the owner's) a row also has what the human may do to that one agent
 *  (`actsOn`): Stop, Steer (a text box opens) on a running subagent, Revive (the same) on one that ended, Stop on a
 *  feature's run. */
export default function Agents(p: {
  rows: readonly JobRow[];
  onPick: (row: number) => void;
  onAct?: OnAct;
}) {
  useClock(p.rows.some((r) => r.status === "running"));
  const now = Date.now() / 1000;
  const root = useRepoRoot();
  const [open, setOpen] = useState<{ key: string; act: Exclude<Act, "stop"> } | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(row: JobRow, act: Act, said: string) {
    if (!p.onAct) return;
    setBusy(true);
    const why = await p.onAct(row, act, said);
    setBusy(false);
    if (why === null) {
      setOpen(null);
      setText("");
      setError(null);
    } else {
      setError({ key: row.key, text: why });
    }
  }

  const label = (act: Act, r: JobRow) => `${LABEL[act]} ${roleName(r.name)}`;
  return (
    <ul className="crew">
      {p.rows.map((r) => {
        const c = agentCells(r, now, root);
        const acts = p.onAct ? actsOn(r) : [];
        const asking = open?.key === r.key ? open.act : null;
        const failed = error?.key === r.key ? error.text : null;
        const numbers = [
          c.tools && `${c.tools} tools`,
          c.requests && `${c.requests} requests`,
          c.tokens && `${c.tokens} tokens`,
          c.context && `${c.context} in context`,
        ];
        const says = [r.status === "running" ? "" : RUN_STATE_LABEL[r.status], c.doing]
          .filter(Boolean)
          .join(": ");
        return (
          <li key={r.key}>
            <Person
              name={r.name}
              state={r.status === "running" ? "run" : "off"}
              says={says || RUN_STATE_LABEL[r.status]}
              title={[says, numbers.filter(Boolean).join(", ")].filter(Boolean).join("\n")}
              onPick={r.row === undefined ? undefined : () => p.onPick(r.row as number)}
            >
              <time>{c.time}</time>
              {acts.map((act) => (
                <button
                  key={act}
                  type="button"
                  className="ghost act"
                  disabled={busy}
                  aria-pressed={asking === act}
                  aria-label={label(act, r)}
                  onClick={() => {
                    setError(null);
                    if (act === "stop") return void send(r, act, "");
                    setOpen(asking === act ? null : { key: r.key, act });
                    setText("");
                  }}
                >
                  {LABEL[act]}
                </button>
              ))}
            </Person>
            {asking !== null && (
              <form
                className="crew-ask"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (text.trim() !== "") void send(r, asking, text.trim());
                }}
              >
                <input
                  // biome-ignore lint/a11y/noAutofocus: opened by the click that asked for it
                  autoFocus
                  value={text}
                  placeholder={PROMPT[asking]}
                  aria-label={`${PROMPT[asking]} (${roleName(r.name)})`}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && setOpen(null)}
                />
                <button type="submit" disabled={busy || text.trim() === ""}>
                  Send
                </button>
              </form>
            )}
            {failed !== null && (
              <p className="note" role="alert">
                {failed}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** One row of the Team pane: a face, a name and what it says of them; `children` is what stands at its right. A row with
 *  `onPick` leads somewhere. */
export function Person(p: {
  name: string;
  state: "run" | "need" | "off";
  head?: string; // in place of the agent's name
  says: string;
  title?: string;
  onPick?: () => void;
  children?: ReactNode;
}) {
  const body = (
    <>
      <Face name={p.name} size={42} state={p.state} />
      <b>{p.head ?? roleName(p.name)}</b>
      <small>{p.says}</small>
    </>
  );
  return (
    <div className="person" title={p.title}>
      {p.onPick ? (
        <button type="button" onClick={p.onPick}>
          {body}
        </button>
      ) : (
        <div>{body}</div>
      )}
      {p.children}
    </div>
  );
}
