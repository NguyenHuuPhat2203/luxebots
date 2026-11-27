import { Glyph, useClock, useRepoRoot } from "../blocks/Frame";
import { agentCells, type JobRow } from "../jobrows";

/** The table of agents (the Work pane has it): a row for the chat's developer, each of its subagents and each agent of its
 *  features (`agentsOf`): state, agent, kind, what it does, tools, requests, tokens, context, time. A row jumps to its card
 *  in the transcript (`onPick`). When the pane is narrow the table scrolls sideways and leaves out the secondary columns
 *  (requests, context). */
export default function Agents(p: { rows: readonly JobRow[]; onPick: (row: number) => void }) {
  useClock(p.rows.some((r) => r.status === "running"));
  const now = Date.now() / 1000;
  const root = useRepoRoot();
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
          </tr>
        </thead>
        <tbody>
          {p.rows.map((r) => {
            const c = agentCells(r, now, root);
            const go = r.row;
            return (
              <tr
                key={r.key}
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
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
