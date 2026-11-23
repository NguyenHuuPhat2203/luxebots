import { useEffect, useRef } from "react";
import { Glyph, useClock, useRepoRoot } from "./blocks/Frame";
import { agentCells, type JobRow } from "./jobrows";

/** The sheet over the stage (the chat on the right stays usable) with a row for the chat's developer, each of its
 *  subagents and each agent of its features (`agentsOf`): state, agent, kind, what it does, tools, requests, tokens,
 *  context, time. A row jumps to its card in the transcript and shuts the sheet (`onPick`). Closes with its button or
 *  Escape, and the focus goes back to where it was (the `Agents` button). Under 640px the table scrolls sideways and
 *  leaves out the secondary columns (requests, context). */
export default function Agents(p: {
  rows: readonly JobRow[];
  onPick: (row: number) => void;
  close: () => void;
}) {
  const { close } = p;
  const from = useRef(document.activeElement);
  const button = useRef<HTMLButtonElement>(null);
  // on open: into the sheet; on close back to the opener, or to the composer when the opener is gone
  useEffect(() => {
    button.current?.focus();
    const opener = from.current;
    return () => {
      const to =
        opener instanceof HTMLElement && opener.isConnected
          ? opener
          : document.querySelector<HTMLElement>("textarea[aria-label=Message]");
      to?.focus();
    };
  }, []);
  useEffect(() => {
    const away = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", away);
    return () => window.removeEventListener("keydown", away);
  }, [close]);
  useClock(p.rows.some((r) => r.status === "running"));
  const now = Date.now() / 1000;
  const root = useRepoRoot();
  return (
    <section className="settings agents" role="dialog" aria-label="Agents">
      <header>
        <h2>Agents</h2>
        <button type="button" ref={button} onClick={close}>
          Close
        </button>
      </header>
      <div className="agents-body">
        {p.rows.length === 0 ? (
          <p className="agents-none">No agents in this chat yet.</p>
        ) : (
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
        )}
      </div>
    </section>
  );
}
