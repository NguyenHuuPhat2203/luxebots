import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import type { ChatListing, FeatureSummary, SlipMessage } from "../../../src/core/wire.ts";
import { type ChatRow, groupChats, standings } from "../../../ui/src/chat_list.ts";
import { repoName } from "../../../ui/src/dock.ts";
import { initials, tints } from "../../../ui/src/project_tile.ts";
import type { Machine } from "../machines.ts";
import type { StreamState } from "../session.ts";
import Face, { type FaceState } from "./Face.tsx";
import Icon from "./Icon.tsx";

export interface TaskListProps {
  readonly machine: Machine;
  readonly repo: string;
  readonly tint?: string;
  readonly chats: readonly ChatListing[];
  readonly slips: readonly SlipMessage[];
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

function formatAgo(unixSeconds: number, nowSeconds: number): string {
  const diff = Math.max(0, nowSeconds - unixSeconds);
  if (diff < 60) return "now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

function faceStateOf(row: ChatRow): FaceState {
  if (row.waiting) return "need";
  return row.running ? "run" : "off";
}

function TaskRowButton(props: {
  readonly row: ChatRow;
  readonly now: number;
  readonly onOpen: (chatId: string) => void;
}): ReactNode {
  const { row } = props;
  const classes = ["m-task-row"];
  if (row.waiting) classes.push("need");
  if (!row.say) classes.push("no-sub");

  return (
    <li>
      <button
        type="button"
        className={classes.join(" ")}
        onClick={(): void => props.onOpen(row.id)}
      >
        <Face name={row.who} size={38} state={faceStateOf(row)} />
        <span className="m-task-title">{row.name}</span>
        {row.updatedAt > 0 && (
          <time className="m-task-time">{formatAgo(row.updatedAt, props.now)}</time>
        )}
        {row.say && <span className="m-task-sub">{row.say}</span>}
      </button>
    </li>
  );
}

function TaskListBody(props: {
  readonly loading: boolean | undefined;
  readonly hasTasks: boolean;
  readonly projectTitle: string;
  readonly machineName: string;
  readonly sections: readonly {
    readonly key: string;
    readonly label: string;
    readonly rows: readonly ChatRow[];
  }[];
  readonly pinned: readonly ChatRow[];
  readonly now: number;
  readonly onOpenChat: (chatId: string) => void;
}): ReactNode {
  if (props.loading && !props.hasTasks) {
    return (
      <div className="m-group">
        <p className="m-group-note">Loading tasks…</p>
      </div>
    );
  }
  if (!props.hasTasks) {
    return (
      <section className="m-empty" aria-label="No tasks yet">
        <h2>No tasks yet</h2>
        <p>
          Start a task in {props.projectTitle} to hand work to one agent or the whole team on{" "}
          {props.machineName}.
        </p>
      </section>
    );
  }
  return (
    <>
      {props.sections.map(
        (section): ReactNode => (
          <section key={section.key} aria-label={section.label}>
            <h3 className="m-section-label">{section.label}</h3>
            <ul className="m-group">
              {section.rows.map(
                (row): ReactNode => (
                  <TaskRowButton key={row.id} row={row} now={props.now} onOpen={props.onOpenChat} />
                ),
              )}
            </ul>
          </section>
        ),
      )}

      {props.pinned.length > 0 && (
        <section aria-label="Feeds">
          <h3 className="m-section-label">Feeds</h3>
          <ul className="m-group">
            {props.pinned.map(
              (row): ReactNode => (
                <TaskRowButton key={row.id} row={row} now={props.now} onOpen={props.onOpenChat} />
              ),
            )}
          </ul>
        </section>
      )}
    </>
  );
}

export default function TaskList(props: TaskListProps): ReactNode {
  const [now, setNow] = useState((): number => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval((): void => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return (): void => window.clearInterval(timer);
  }, []);

  const projectTitle = repoName(props.repo);
  const projectTint = props.tint ?? tints([props.repo]).get(props.repo);
  const standingMap = standings(props.slips, props.features);
  const { sections, pinned } = groupChats({
    chats: props.chats,
    selected: "",
    fresh: true,
    standings: standingMap,
    running: props.running,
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
          onClick={props.onBack}
        >
          <Icon name="chevron-left" />
        </button>
        <span
          className="m-square sm"
          aria-hidden
          style={{ "--tint": projectTint } as CSSProperties}
        >
          {initials(props.repo)}
        </span>
        <div className="m-head-title">
          <h1>{projectTitle}</h1>
          <span className="m-head-sub">{props.machine.name}</span>
        </div>
        {props.onRefresh && (
          <div className="m-head-acts">
            <button
              type="button"
              className="btn-icon"
              aria-label="Refresh tasks"
              disabled={props.loading}
              onClick={props.onRefresh}
            >
              <Icon name="refresh-cw" className={props.loading ? "icon-spin" : undefined} />
            </button>
          </div>
        )}
      </header>

      <main className="m-body">
        {props.streamState === "reconnecting" && (
          <div className="m-banner warn" role="status">
            <Icon name="loader-circle" className="icon-spin" />
            <span>Reconnecting to {props.machine.name}…</span>
          </div>
        )}
        {props.error && (
          <div className="m-banner err" role="alert">
            <Icon name="triangle-alert" />
            <span>{props.error}</span>
          </div>
        )}
        <TaskListBody
          loading={props.loading}
          hasTasks={hasTasks}
          projectTitle={projectTitle}
          machineName={props.machine.name}
          sections={sections}
          pinned={pinned}
          now={now}
          onOpenChat={props.onOpenChat}
        />
      </main>

      <div className="m-foot-cta">
        <button type="button" className="btn-accent" onClick={props.onNewTask}>
          <Icon name="plus" />
          New task
        </button>
      </div>
    </div>
  );
}
