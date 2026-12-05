import { Fragment, useState } from "react";
import { Glyph, useClock, useRepoRoot } from "../blocks/Frame";
import { type Act, actsOn, agentCells, type JobRow } from "../jobrows";

/** What the human did to a row: null when the server took it, else its reason. `text` is empty for a stop. */
export type OnAct = (row: JobRow, act: Act, text: string) => Promise<string | null>;

const LABEL: Record<Act, string> = { stop: "Stop", steer: "Steer", revive: "Revive" };
const PROMPT: Record<Exclude<Act, "stop">, string> = {
  steer: "Tell it something",
  revive: "What should it do next",
};

/** The table of agents (the Work pane has it): a row for the chat's developer, each of its subagents and each agent of its
 *  features (`agentsOf`): state, agent, kind, what it does, tools, requests, tokens, context, time. A row jumps to its card
 *  in the transcript (`onPick`). When the pane is narrow the table scrolls sideways and leaves out the secondary columns
 *  (requests, context). With `onAct` (the owner's) a row also has what the human may do to that one agent (`actsOn`):
 *  Stop, Steer (a text box opens) on a running subagent, Revive (the same) on one that ended, Stop on a feature's run. */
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

  return (
    <div className="agents">
      <table>
        <thead>
          <tr>
            <th>State</th>
            <th>Agent</th>
            <th>Kind</th>
            <th>Doing</th>
            <th className="num">Tools</th>
            <th className="num opt">Req</th>
            <th className="num">Tok</th>
            <th className="num opt">Ctx</th>
            <th className="num">Time</th>
            {p.onAct && <th />}
          </tr>
        </thead>
        <tbody>
          {p.rows.map((r) => {
            const c = agentCells(r, now, root);
            const go = r.row;
            const acts = p.onAct ? actsOn(r) : [];
            const asking = open?.key === r.key ? open.act : null;
            const failed = error?.key === r.key ? error.text : null;
            return (
              <Fragment key={r.key}>
                <tr
                  className={go === undefined ? undefined : "go"}
                  onClick={go === undefined ? undefined : () => p.onPick(go)}
                >
                  <td className="state">
                    <Glyph state={r.status} /> {c.status}
                  </td>
                  <td className="name">
                    {go === undefined ? (
                      c.name
                    ) : (
                      <button
                        type="button"
                        className="ghost"
                        title="Show it in the transcript"
                        onClick={(e) => {
                          e.stopPropagation();
                          p.onPick(go);
                        }}
                      >
                        {c.name}
                      </button>
                    )}
                  </td>
                  <td>{c.kind}</td>
                  <td className="doing">{c.doing}</td>
                  <td className="num">{c.tools}</td>
                  <td className="num opt">{c.requests}</td>
                  <td className="num">{c.tokens}</td>
                  <td className="num opt">{c.context}</td>
                  <td className="num">{c.time}</td>
                  {p.onAct && (
                    <td className="acts">
                      {acts.map((act) => (
                        <button
                          key={act}
                          type="button"
                          className="ghost"
                          disabled={busy}
                          aria-pressed={asking === act}
                          title={`${LABEL[act]} ${r.name}`}
                          onClick={(e) => {
                            e.stopPropagation(); // the row jumps to its card on a click
                            setError(null);
                            if (act === "stop") return void send(r, act, "");
                            setOpen(asking === act ? null : { key: r.key, act });
                            setText("");
                          }}
                        >
                          {LABEL[act]}
                        </button>
                      ))}
                    </td>
                  )}
                </tr>
                {(asking !== null || failed !== null) && (
                  <tr className="agent-ask">
                    <td colSpan={10}>
                      {asking !== null && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (text.trim() !== "") void send(r, asking, text.trim());
                          }}
                        >
                          <input
                            // biome-ignore lint/a11y/noAutofocus: opened by the click that asked for it
                            autoFocus
                            value={text}
                            placeholder={`${PROMPT[asking]} (${r.name})`}
                            aria-label={`${PROMPT[asking]} (${r.name})`}
                            onChange={(e) => setText(e.target.value)}
                            onKeyDown={(e) => e.key === "Escape" && setOpen(null)}
                          />
                          <button type="submit" disabled={busy || text.trim() === ""}>
                            Send
                          </button>
                        </form>
                      )}
                      {failed !== null && <p className="agent-error">{failed}</p>}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
