import {
  type FormEvent,
  type ReactNode,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import type { GitAct } from "../../../src/core/wire.ts";
import { Path } from "../blocks/Frame.tsx";
import { count } from "../format.ts";
import type { Git } from "../useGit.ts";
import { FileDiff } from "./CommitView.tsx";

const STATUS_NOTE = { added: "new", deleted: "deleted", changed: "" } as const;

let unsentCommitMessage: string = "";

type LeftFile = Git["left"][number];

type CommitFormProps = {
  message: string;
  isReady: boolean;
  fileCount: number;
  branch: string | null | undefined;
  onMessage: (text: string) => void;
  onCommit: () => void;
};

function CommitForm({
  message,
  isReady,
  fileCount,
  branch,
  onMessage,
  onCommit,
}: CommitFormProps): ReactNode {
  return (
    <form
      className="git-new"
      onSubmit={(event: FormEvent): void => {
        event.preventDefault();
        onCommit();
      }}
    >
      <label>
        What this commit is for
        <textarea
          rows={2}
          placeholder="for example: the login button answers a second click"
          value={message}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
            onMessage(event.target.value)
          }
          onKeyDown={(event: KeyboardEvent): void => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) onCommit();
          }}
        />
      </label>
      <div className="git-actions">
        <button type="submit" className="primary" disabled={!isReady} title="Ctrl+Enter">
          Commit {count(fileCount, "file")}
          {branch ? ` on ${branch}` : ""}
        </button>
      </div>
    </form>
  );
}

type ChangedFileProps = {
  file: LeftFile;
  isIncluded: boolean;
  isOpen: boolean;
  onToggleIncluded: (path: string) => void;
  onToggleOpen: (path: string) => void;
};

function ChangedFile({
  file,
  isIncluded,
  isOpen,
  onToggleIncluded,
  onToggleOpen,
}: ChangedFileProps): ReactNode {
  const note = STATUS_NOTE[file.status];
  return (
    <li>
      <input
        type="checkbox"
        aria-label={`Commit ${file.file}`}
        checked={isIncluded}
        onChange={(): void => onToggleIncluded(file.file)}
      />
      <button
        type="button"
        aria-expanded={isOpen}
        aria-pressed={isOpen}
        title={file.file}
        onClick={(): void => onToggleOpen(file.file)}
      >
        <span className="changed-file-name">
          <Path path={file.file} />
          {note && <small className="changed-file-note">{note}</small>}
        </span>
      </button>
      {isOpen && <FileDiff id="" file={file.file} />}
    </li>
  );
}

type UncommittedProps = {
  git: Git;
  locked: boolean;
  act: (action: GitAct) => Promise<boolean>;
};

export default function Uncommitted({ git, locked, act }: UncommittedProps): ReactNode {
  const { left, branch, busy } = git;
  const [message, setMessage] = useState(unsentCommitMessage);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [openFile, setOpenFile] = useState<string | null>(null);
  const chosen = left.filter((file) => !excluded.has(file.file)).map((file) => file.file);
  const keepMessage = (text: string): void => {
    unsentCommitMessage = text;
    setMessage(text);
  };
  const isReady = !locked && !busy && chosen.length > 0 && message.trim() !== "";
  const commit = (): void => {
    if (isReady)
      void act({ do: "commit", message, files: chosen }).then((isDone: boolean): void => {
        if (isDone) keepMessage("");
      });
  };
  const toggleIncluded = (path: string): void => {
    const next = new Set(excluded);
    if (!next.delete(path)) next.add(path);
    setExcluded(next);
  };
  return (
    <div className="git-left">
      <CommitForm
        message={message}
        isReady={isReady}
        fileCount={chosen.length}
        branch={branch}
        onMessage={keepMessage}
        onCommit={commit}
      />
      <ul className="changed-files git-ticks">
        {left.map(
          (file): ReactNode => (
            <ChangedFile
              key={file.file}
              file={file}
              isIncluded={!excluded.has(file.file)}
              isOpen={openFile === file.file}
              onToggleIncluded={toggleIncluded}
              onToggleOpen={(path: string): void => setOpenFile(openFile === path ? null : path)}
            />
          ),
        )}
      </ul>
    </div>
  );
}
