import { type CSSProperties, useEffect, useState } from "react";
import type { Chat, FeatureSummary, SlipMsg } from "../../../src/core/wire.ts";
import { type ChatRow, groupChats, standings } from "../../../ui/src/chats.ts";
import { repoName } from "../../../ui/src/dock.ts";
import { initials, tints } from "../../../ui/src/projects.ts";
import type { Machine } from "../machines.ts";
import type { StreamState } from "../session.ts";
import Face from "./Face.tsx";
import Icon from "./Icon.tsx";

export interface TaskListProps {
  readonly machine: Machine;
  readonly repo: string;
  readonly tint?: string;
  readonly chats: readonly Chat[];
  readonly slips: readonly SlipMsg[];
  readonly features: readonly FeatureSummary[];
  readonly running: ReadonlySet<string>;
  readonly streamState?: StreamState;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly onBack: () => void;
  readonly onOpenChat: (chatId: string) => void;
  readonly onNewTask: () => void;
  readonly onRefresh?: () => void;
}

/** Pure relative time formatter for unix seconds: `now`, `5m`, `3h`, `2d`. */
function formatAgo(unixSeconds: number, nowSeconds: number): string {
  const diff = Math.max(0, nowSeconds - unixSeconds);
  if (diff < 60) return "now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

function TaskRowButton(p: {
  readonly row: ChatRow;
  readonly now: number;
  readonly onOpen: (chatId: string) => void;
}) {
  const { row } = p;
  const state = row.waiting ? "need" : row.running ? "run" : "off";
  const classes = ["m-task-row"];
  if (row.waiting) classes.push("need");
  if (!row.say) classes.push("no-sub");

  return (
    <li>
      <button type="button" className={classes.join(" ")} onClick={() => p.onOpen(row.id)}>
        <Face name={row.who} size={38} state={state} />
        <span className="m-task-title">{row.name}</span>
        {row.at > 0 && <time className="m-task-time">{formatAgo(row.at, p.now)}</time>}
        {row.say && <span className="m-task-sub">{row.say}</span>}
      </button>
    </li>
  );
}

/** Screen 2: Grouped task list (`Needs you`, `Working`, `Today`, `Yesterday`, `Earlier`) for one `(machine, repo)`. */
export default function TaskList(p: TaskListProps) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const projectTitle = repoName(p.repo);
  const projectTint = p.tint ?? tints([p.repo]).get(p.repo);
  const standingMap = standings(p.slips, p.features);
  const { sections, pinned } = groupChats({
    chats: p.chats,
    selected: "",
    fresh: true,
    standings: standingMap,
    running: p.running,
    now,
  });

  const hasTasks = sections.length > 0 || pinned.length > 0;

  return (
    <div className="m-screen">
      <header className="m-head with-back">
        <button
          type="button"
          className="btn-icon"
          aria-label="Back to computers"
          onClick={p.onBack}
        >
          <Icon name="chevron-left" />
        </button>

        <span
          className="m-square sm"
          aria-hidden
          style={{ "--tint": projectTint } as CSSProperties}
        >
          {initials(p.repo)}
        </span>

        <div className="m-head-title">
          <h1>{projectTitle}</h1>
          <span className="m-head-sub">{p.machine.name}</span>
        </div>

        {p.onRefresh && (
          <div className="m-head-acts">
            <button
              type="button"
              className="btn-icon"
              aria-label="Refresh tasks"
              disabled={p.loading}
              onClick={p.onRefresh}
            >
              <Icon name="refresh-cw" className={p.loading ? "icon-spin" : undefined} />
            </button>
          </div>
        )}
      </header>

      <main className="m-body">
        {p.streamState === "reconnecting" && (
          <div className="m-banner warn" role="status">
            <Icon name="loader-circle" className="icon-spin" />
            <span>Reconnecting to {p.machine.name}…</span>
          </div>
        )}

        {p.error && (
          <div className="m-banner err" role="alert">
            <Icon name="triangle-alert" />
            <span>{p.error}</span>
          </div>
        )}

        {p.loading && !hasTasks ? (
          <div className="m-group">
            <p className="m-group-note">Loading tasks…</p>
          </div>
        ) : !hasTasks ? (
          <section className="m-empty" aria-label="No tasks yet">
            <h2>No tasks yet</h2>
            <p>
              Start a task in {projectTitle} to hand work to one agent or the whole team on{" "}
              {p.machine.name}.
            </p>
          </section>
        ) : (
          <>
            {sections.map((section) => (
              <section key={section.key} aria-label={section.label}>
                <h3 className="m-section-label">{section.label}</h3>
                <ul className="m-group">
                  {section.rows.map((row) => (
                    <TaskRowButton key={row.id} row={row} now={now} onOpen={p.onOpenChat} />
                  ))}
                </ul>
              </section>
            ))}

            {pinned.length > 0 && (
              <section aria-label="Feeds">
                <h3 className="m-section-label">Feeds</h3>
                <ul className="m-group">
                  {pinned.map((row) => (
                    <TaskRowButton key={row.id} row={row} now={now} onOpen={p.onOpenChat} />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </main>

      <div className="m-foot-cta">
        <button type="button" className="btn-accent" onClick={p.onNewTask}>
          <Icon name="plus" />
          New task
        </button>
      </div>
    </div>
  );
}
