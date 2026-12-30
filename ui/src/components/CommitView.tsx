import { useEffect, useMemo, useState } from "react";
import type { ChangeDiffBody, GitAct, GitCommitBody } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { diffLines, moreHead } from "../blocks.ts";
import { Path } from "../blocks/Frame.tsx";
import { numbered, type Row, totals } from "../change_view.ts";
import { chipsAt, shortId } from "../commit_graph.ts";
import { linkify } from "../shared.tsx";
import type { Git } from "../useGit.ts";
import { RefChip } from "./History.tsx";
import Icon from "./Icon.tsx";

/** Lines of a diff before the fold. */
const FOLD = 200;
const WORD = { added: "new", deleted: "deleted", renamed: "renamed", changed: "" } as const;

/** One commit: what its message says, its files with their diffs, and what the human can do from it. */
export default function CommitView(p: {
  id: string;
  git: Git;
  locked: boolean;
  act: (a: GitAct) => Promise<boolean>;
  /** another commit, "": none */
  onOpen: (id: string) => void;
  /** opens the form for a new branch at this commit */
  onBranch: (from: string, label: string) => void;
}) {
  const { id, git } = p;
  const [commit, setCommit] = useState<GitCommitBody | null>(null);
  const [why, setWhy] = useState("");
  const [file, setFile] = useState<string | null>(null); // the file whose diff is open
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let stale = false;
    request<GitCommitBody>(`/api/repo/commit?id=${id}`).then((r) => {
      if (stale) return;
      if (r.ok) {
        setCommit(r.body);
        setFile(r.body.files.length === 1 ? r.body.files[0].file : null);
      } else setWhy(r.error);
    });
    return () => {
      stale = true;
    };
  }, [id]);
  const chips = useMemo(() => chipsAt(git.refs, git.branch).get(id) ?? [], [git, id]);
  const close = (
    <button
      type="button"
      className="ib"
      title="Close the commit"
      aria-label="Close the commit"
      onClick={() => p.onOpen("")}
    >
      <Icon name="x" />
    </button>
  );
  if (!commit)
    return (
      <section className="gt-commit">
        <header>
          <p className="work-none fl-none" role="status">
            {why || "Loading…"}
          </p>
          {close}
        </header>
      </section>
    );
  const name = shortId(id);
  const onto = git.branch;
  const still = p.locked || git.busy || onto === null;
  const sum = totals(commit.files.map((f) => ({ ...f, endings: 0, edited: false })));
  const ask = (what: "pick" | "revert", said: string) => {
    if (window.confirm(said)) void p.act({ do: what, id });
  };
  return (
    <section className="gt-commit" aria-label={commit.subject}>
      <header>
        <h3>{commit.subject || "(no message)"}</h3>
        {close}
      </header>
      {chips.length > 0 && (
        <p className="gt-chips">
          {chips.map((c) => (
            <RefChip key={c.ref.ref} chip={c} />
          ))}
        </p>
      )}
      {commit.body && <p className="gt-body">{linkify(commit.body)}</p>}
      <dl>
        <dt>By</dt>
        <dd title={commit.email}>
          {commit.author}, {new Date(commit.at * 1000).toLocaleString()}
        </dd>
        <dt>Commit</dt>
        <dd>
          <code>{name}</code>
          <button
            type="button"
            className="gt-link"
            onClick={() =>
              void navigator.clipboard.writeText(id).then(
                () => setCopied(true),
                () => {},
              )
            }
          >
            {copied ? "Copied" : "Copy the whole id"}
          </button>
        </dd>
        {commit.parents.length > 0 && (
          <>
            <dt>{commit.parents.length > 1 ? "Merges" : "After"}</dt>
            <dd>
              {commit.parents.map((x) => (
                <button key={x} type="button" className="gt-link" onClick={() => p.onOpen(x)}>
                  <code>{shortId(x)}</code>
                </button>
              ))}
            </dd>
          </>
        )}
      </dl>
      <div className="gt-acts">
        <button type="button" disabled={p.locked} onClick={() => p.onBranch(id, name)}>
          New branch here
        </button>
        <button
          type="button"
          disabled={still}
          title={`Cherry-pick: what this commit changed, as a new commit on ${onto}`}
          onClick={() => ask("pick", `Copy what ${name} changed onto ${onto}, as a new commit?`)}
        >
          Cherry-pick
        </button>
        <button
          type="button"
          disabled={still}
          title={`Revert: a new commit on ${onto} that takes this one back`}
          onClick={() =>
            ask("revert", `Take ${name} back with a new commit on ${onto}? The history keeps both.`)
          }
        >
          Revert
        </button>
      </div>
      <h4>
        Files<small>{commit.total}</small>
        <small className="ch-sum">
          <span className="add">+{sum.added}</span> <span className="del">−{sum.removed}</span>
        </small>
      </h4>
      <ul className="cfiles">
        {commit.files.map((f) => (
          <li key={f.file}>
            <button
              type="button"
              aria-expanded={file === f.file}
              aria-pressed={file === f.file}
              title={f.was ? `${f.was}\n→ ${f.file}` : f.file}
              onClick={() => setFile(file === f.file ? null : f.file)}
            >
              <span className="cf-name">
                <Path path={f.file} />
                {WORD[f.status] && <small className="cf-note">{WORD[f.status]}</small>}
              </span>
              {!f.binary && (
                <span className="cf-n">
                  <span className="add">+{f.added}</span> <span className="del">−{f.removed}</span>
                </span>
              )}
            </button>
            {file === f.file && <FileDiff id={id} file={f.file} />}
          </li>
        ))}
      </ul>
      {commit.total > commit.files.length && (
        <p className="work-none">
          {commit.total - commit.files.length} more files are not listed here.
        </p>
      )}
    </section>
  );
}

/** What a commit did to one file; an empty `id`: what is not committed in it. */
export function FileDiff({ id, file }: { id: string; file: string }) {
  const [shown, setShown] = useState<{ body: ChangeDiffBody; rows: Row[] } | string>("Loading…");
  const [all, setAll] = useState(false);
  useEffect(() => {
    let stale = false;
    request<ChangeDiffBody>(`/api/repo/diff?id=${id}&file=${encodeURIComponent(file)}`).then(
      (r) => {
        if (stale) return;
        setShown(r.ok ? { body: r.body, rows: numbered(diffLines(r.body.diff)) } : r.error);
      },
    );
    return () => {
      stale = true;
    };
  }, [id, file]);
  if (typeof shown === "string") return <p className="work-none">{shown}</p>;
  const { body, rows } = shown;
  if (body.binary) return <p className="work-none">A binary file: there is no text to show.</p>;
  if (rows.length === 0) return <p className="work-none">No line of text changed.</p>;
  const lines = all ? rows : rows.slice(0, FOLD);
  return (
    <div className="cdiff still">
      {lines.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat; their place is their identity
        <div key={i} className={r.n === 0 ? "ln d-hunk" : `ln d-${r.k}`}>
          {r.n > 0 && <span className="lno">{r.n}</span>}
          {r.t}
        </div>
      ))}
      {lines.length < rows.length && (
        <button type="button" className="cmore" onClick={() => setAll(true)}>
          {moreHead(rows.length - lines.length)}
        </button>
      )}
      {body.truncated && (
        <p className="work-none">The diff is cut here: it has more lines than the pane shows.</p>
      )}
    </div>
  );
}
