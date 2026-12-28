import { useEffect, useState } from "react";
import type { GitAct, GitBody } from "../../../src/core/wire.ts";
import { Path } from "../blocks/Frame.tsx";
import { count } from "../fmt.ts";
import { FileDiff } from "./CommitView.tsx";
import Icon from "./Icon.tsx";

type Git = NonNullable<GitBody["git"]>;
const WORD = { added: "new", deleted: "deleted", changed: "" } as const;

/** What was typed and not committed yet: kept while the page lives, for the tab picked again. */
let draft = "";

/** The files of the folder that are not committed, each with its diff, and the form that commits those that are ticked. */
export default function Uncommitted(p: {
  git: Git;
  locked: boolean;
  /** false: it was not done */
  act: (a: GitAct) => Promise<boolean>;
  onClose: () => void;
}) {
  const { left, branch, busy } = p.git;
  const [message, setMessage] = useState(draft);
  const [out, setOut] = useState<ReadonlySet<string>>(new Set()); // the files left out
  const [file, setFile] = useState<string | null>(null); // the one whose diff is open
  const { onClose } = p;
  useEffect(() => {
    if (left.length === 0) onClose(); // committed, or put back elsewhere
  }, [left, onClose]);
  const chosen = left.filter((f) => !out.has(f.file)).map((f) => f.file);
  const say = (text: string) => {
    draft = text;
    setMessage(text);
  };
  const ready = !p.locked && !busy && chosen.length > 0 && message.trim() !== "";
  const commit = () => {
    if (ready)
      void p.act({ do: "commit", message, files: chosen }).then((done) => {
        if (done) say("");
      });
  };
  const flip = (name: string) => {
    const next = new Set(out);
    if (!next.delete(name)) next.add(name);
    setOut(next);
  };
  return (
    <section className="gt-commit" aria-label="Not committed">
      <header>
        <button
          type="button"
          className="ib fl-back"
          title="Back to the history"
          aria-label="Back to the history"
          onClick={onClose}
        >
          <Icon name="chevron-left" />
        </button>
        <h3>Not committed yet</h3>
      </header>
      <form
        className="gt-new"
        onSubmit={(e) => {
          e.preventDefault();
          commit();
        }}
      >
        <label>
          What this commit is for
          <textarea
            rows={2}
            placeholder="for example: the login button answers a second click"
            value={message}
            onChange={(e) => say(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) commit();
            }}
          />
        </label>
        <div className="gt-acts">
          <button type="submit" className="primary" disabled={!ready} title="Ctrl+Enter">
            Commit {count(chosen.length, "file")}
            {branch ? ` on ${branch}` : ""}
          </button>
        </div>
      </form>
      <h4>
        Files<small>{left.length}</small>
      </h4>
      <ul className="cfiles gt-ticks">
        {left.map((f) => (
          <li key={f.file}>
            <input
              type="checkbox"
              aria-label={`Commit ${f.file}`}
              checked={!out.has(f.file)}
              onChange={() => flip(f.file)}
            />
            <button
              type="button"
              aria-expanded={file === f.file}
              aria-pressed={file === f.file}
              title={f.file}
              onClick={() => setFile(file === f.file ? null : f.file)}
            >
              <span className="cf-name">
                <Path path={f.file} />
                {WORD[f.status] && <small className="cf-note">{WORD[f.status]}</small>}
              </span>
            </button>
            {file === f.file && <FileDiff id="" file={f.file} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
