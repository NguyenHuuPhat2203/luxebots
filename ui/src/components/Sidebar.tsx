import { type ReactNode, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ChatListing } from "../../../src/core/wire.ts";
import { type ChatRow, type ChatStanding, groupChats } from "../chat_list.ts";
import { timeAgo } from "../shared.tsx";
import Face, { type FaceState } from "./Face.tsx";
import Icon from "./Icon.tsx";

const FACE_SIZE_PX: number = 38;
const MS_PER_SECOND: number = 1000;

function faceStateOf(row: ChatRow): FaceState {
  if (row.waiting) return "need";
  return row.running ? "run" : "off";
}

function copyWarning(chats: readonly ChatListing[], chatId: string): string {
  const copy = chats.find((chat) => chat.id === chatId)?.copy;
  const isSharedWithAFork = chats.some(
    (chat) => chat.id !== chatId && chat.copy?.dir === copy?.dir,
  );
  if (!copy || isSharedWithAFork) return "";
  return " So is its own copy of the code, with what you did not bring into your folder or push.";
}

type TaskRowProps = {
  row: ChatRow;
  isDeletable: boolean;
  onSelect: (id: string) => void;
  onRemove: (row: ChatRow) => Promise<void>;
};

function TaskRow({ row, isDeletable, onSelect, onRemove }: TaskRowProps): ReactNode {
  return (
    <li className={isDeletable && !row.running ? "has-row-action" : undefined}>
      <button
        type="button"
        className={row.waiting ? "task need" : "task"}
        aria-current={row.selected || undefined}
        title={row.name}
        aria-keyshortcuts={isDeletable ? "Delete" : undefined}
        onClick={(): void => onSelect(row.id)}
        onKeyDown={(event: ReactKeyboardEvent): void => {
          if (isDeletable && event.key === "Delete") void onRemove(row);
        }}
      >
        <Face name={row.who} size={FACE_SIZE_PX} state={faceStateOf(row)} />
        <span className="task-title">{row.name}</span>
        {row.updatedAt > 0 && <time>{timeAgo(row.updatedAt)}</time>}
        {row.say && <small>{row.say}</small>}
      </button>
      {isDeletable && !row.running && (
        <button
          type="button"
          className="row-action"
          tabIndex={-1}
          title="Delete this task (Del)"
          aria-label={`Delete the task ${row.name}`}
          onClick={(): void => void onRemove(row)}
        >
          <Icon name="trash-2" />
        </button>
      )}
    </li>
  );
}

type SidebarProps = {
  chats: ChatListing[];
  selected: string;
  fresh: boolean;
  standings: ReadonlyMap<string, ChatStanding>;
  running: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onDelete: (id: string) => Promise<string>;
};

export default function Sidebar({
  chats,
  selected,
  fresh,
  standings,
  running,
  onSelect,
  onDelete,
}: SidebarProps): ReactNode {
  const [deleteRefusal, setDeleteRefusal] = useState("");
  const { sections, pinned } = groupChats({
    chats,
    selected,
    fresh,
    standings,
    running,
    now: Date.now() / MS_PER_SECOND,
  });
  const remove = async (row: ChatRow): Promise<void> => {
    const warning = copyWarning(chats, row.id);
    setDeleteRefusal("");
    if (confirm(`Delete the task “${row.name}”? Its conversation is gone for good.${warning}`))
      setDeleteRefusal(await onDelete(row.id));
  };
  const rowsOf = (rows: readonly ChatRow[], isDeletable: boolean): ReactNode => (
    <ul>
      {rows.map(
        (row): ReactNode => (
          <TaskRow
            key={row.id}
            row={row}
            isDeletable={isDeletable}
            onSelect={onSelect}
            onRemove={remove}
          />
        ),
      )}
    </ul>
  );
  return (
    <div className="tasks">
      {deleteRefusal && (
        <p className="tasks-kept" role="alert">
          Not deleted: {deleteRefusal}.
        </p>
      )}
      {sections.map(
        (section): ReactNode => (
          <section key={section.key} aria-label={section.label}>
            <h3>{section.label}</h3>
            {rowsOf(section.rows, true)}
          </section>
        ),
      )}
      {pinned.length > 0 && (
        <section aria-label="Feeds">
          <h3>Feeds</h3>
          {rowsOf(pinned, false)}
        </section>
      )}
    </div>
  );
}
