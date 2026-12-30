import { type ReactNode, useEffect, useRef, useState } from "react";
import type { UsageBody } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { memory, memoryHog, percent } from "../machine_usage.ts";
import { useDismiss } from "../shared.tsx";
import Icon from "./Icon.tsx";

const REFRESH_DELAY_MS: number = 3000;

export function useUsage(isAsked: boolean): UsageBody | null {
  const [usage, setUsage] = useState<UsageBody | null>(null);
  useEffect(() => {
    if (!isAsked) return;
    let isOver = false;
    let timer = 0;
    const refreshThenSchedule = async (): Promise<void> => {
      if (!document.hidden) {
        const reply = await request<UsageBody | null>("/api/usage");
        if (isOver) return;
        setUsage(reply.ok ? reply.body : null);
      }
      timer = window.setTimeout(refreshThenSchedule, REFRESH_DELAY_MS);
    };
    void refreshThenSchedule();
    return (): void => {
      isOver = true;
      clearTimeout(timer);
      setUsage(null);
    };
  }, [isAsked]);
  return usage;
}

export function UsageChip({ usage }: { usage: UsageBody }): ReactNode {
  const [isOpen, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useDismiss(isOpen, box, (): void => setOpen(false));
  return (
    <span className="usage" ref={box}>
      <button
        type="button"
        className={memoryHog(usage) ? "short" : undefined}
        aria-expanded={isOpen}
        title="What the agents use of this computer"
        onClick={(): void => setOpen(!isOpen)}
      >
        <Icon name="cpu" />
        {usage.cpu !== null && `CPU ${percent(usage.cpu)}, `}RAM {memory(usage.ramBytes)}
      </button>
      {isOpen && <UsagePanel usage={usage} />}
    </span>
  );
}

function UsagePanel({ usage }: { usage: UsageBody }): ReactNode {
  const usedBytes = usage.totalBytes - usage.freeBytes;
  const agentsBytes = Math.min(usage.ramBytes, usedBytes);
  const widthOf = (bytes: number): string => `${Math.min(100, (bytes / usage.totalBytes) * 100)}%`;
  return (
    <div className="pop-panel" role="dialog" aria-label="What the agents use">
      <UsageTable usage={usage} />
      <p>
        This computer: {memory(usedBytes)} of {memory(usage.totalBytes)} in use
      </p>
      <div className="usage-bar" aria-hidden>
        <i style={{ width: widthOf(agentsBytes) }} />
        <i style={{ width: widthOf(usedBytes - agentsBytes) }} />
      </div>
      <p>Green is the agents, grey is everything else.</p>
    </div>
  );
}

function UsageTable({ usage }: { usage: UsageBody }): ReactNode {
  const cpuText = (cpu: number | null): string =>
    usage.cpu === null || cpu === null ? "" : percent(cpu);
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">What the agents use</th>
          <th scope="col">CPU</th>
          <th scope="col">RAM</th>
        </tr>
      </thead>
      <tbody>
        {usage.rows.map(
          (row): ReactNode => (
            <tr key={row.name}>
              <td title={row.name}>{row.name}</td>
              <td>{cpuText(row.cpu)}</td>
              <td>{memory(row.ramBytes)}</td>
            </tr>
          ),
        )}
      </tbody>
      <tfoot>
        <tr>
          <td>Together{usage.more > 0 && `, with ${usage.more} small ones`}</td>
          <td>{cpuText(usage.cpu)}</td>
          <td>{memory(usage.ramBytes)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

export function LowMemoryWarning({ usage }: { usage: UsageBody | null }): ReactNode {
  const [isDismissed, setDismissed] = useState(false);
  const heaviest = usage && memoryHog(usage);
  if (!usage || !heaviest || isDismissed) return null;
  return (
    <div className="low-memory" role="status">
      <span>
        This computer has {memory(usage.freeBytes)} of memory left.{" "}
        <b title={heaviest.name}>{heaviest.name}</b> uses {memory(heaviest.ramBytes)}. Stop ends it.
      </span>
      <button type="button" onClick={(): void => setDismissed(true)}>
        Dismiss
      </button>
    </div>
  );
}
