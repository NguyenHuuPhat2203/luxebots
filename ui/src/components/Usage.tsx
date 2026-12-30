import { useEffect, useRef, useState } from "react";
import type { UsageBody } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { useDismiss } from "../shared.tsx";
import { memory, percent, memoryHog } from "../machine_usage.ts";
import Icon from "./Icon.tsx";

const EVERY_MS = 3000;

/** What the agents use of this machine, asked while `on` and the page is looked at; null: nothing to say. */
export function useUsage(on: boolean): UsageBody | null {
  const [usage, setUsage] = useState<UsageBody | null>(null);
  useEffect(() => {
    if (!on) return;
    let over = false;
    let timer = 0;
    const look = async () => {
      if (!document.hidden) {
        const r = await request<UsageBody | null>("/api/usage");
        if (over) return;
        setUsage(r.ok ? r.body : null);
      }
      timer = window.setTimeout(look, EVERY_MS); // after the answer: a slow machine is not asked twice at once
    };
    void look();
    return () => {
      over = true;
      clearTimeout(timer);
      setUsage(null);
    };
  }, [on]);
  return usage;
}

/** The part of the status line: CPU and memory of the agents and their commands, a click tells which command takes how much. */
export function UsageChip({ usage: u }: { usage: UsageBody }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useDismiss(open, box, () => setOpen(false));
  const used = u.total - u.free;
  const share = (bytes: number) => `${Math.min(100, (bytes / u.total) * 100)}%`;
  const mine = Math.min(u.ram, used);
  return (
    <span className="usage" ref={box}>
      <button
        type="button"
        className={memoryHog(u) ? "short" : undefined}
        aria-expanded={open}
        title="What the agents use of this computer"
        onClick={() => setOpen(!open)}
      >
        <Icon name="cpu" />
        {u.cpu !== null && `CPU ${percent(u.cpu)}, `}RAM {memory(u.ram)}
      </button>
      {open && (
        <div className="pop-panel" role="dialog" aria-label="What the agents use">
          <table>
            <thead>
              <tr>
                <th scope="col">What the agents use</th>
                <th scope="col">CPU</th>
                <th scope="col">RAM</th>
              </tr>
            </thead>
            <tbody>
              {u.rows.map((r) => (
                <tr key={r.name}>
                  <td title={r.name}>{r.name}</td>
                  <td>{u.cpu === null ? "" : percent(r.cpu)}</td>
                  <td>{memory(r.ram)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Together{u.more > 0 && `, with ${u.more} small ones`}</td>
                <td>{u.cpu === null ? "" : percent(u.cpu)}</td>
                <td>{memory(u.ram)}</td>
              </tr>
            </tfoot>
          </table>
          <p>
            This computer: {memory(used)} of {memory(u.total)} in use
          </p>
          <div className="usage-bar" aria-hidden>
            <i style={{ width: share(mine) }} />
            <i style={{ width: share(used - mine) }} />
          </div>
          <p>Green is the agents, grey is everything else.</p>
        </div>
      )}
    </span>
  );
}

/** Over the composer, when a command of the agents is about to fill the machine's memory. */
export function LowMemoryWarning({ usage: u }: { usage: UsageBody | null }) {
  const [shut, setShut] = useState(false);
  const one = u && memoryHog(u);
  if (!u || !one || shut) return null;
  return (
    <div className="low-memory" role="status">
      <span>
        This computer has {memory(u.free)} of memory left. <b title={one.name}>{one.name}</b> uses{" "}
        {memory(one.ram)}. Stop ends it.
      </span>
      <button type="button" onClick={() => setShut(true)}>
        Dismiss
      </button>
    </div>
  );
}
