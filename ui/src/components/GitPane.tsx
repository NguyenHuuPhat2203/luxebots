import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChannelMsg, GitAct, GitBody } from "../../../src/core/wire.ts";
import { call, jsonInit } from "../api.ts";
import { Loader } from "../changes.ts";
import { count } from "../fmt.ts";
import Branches, { type Asked } from "./Branches.tsx";
import CommitView from "./CommitView.tsx";
import History, { LEFT } from "./History.tsx";
import Icon from "./Icon.tsx";
import Uncommitted from "./Uncommitted.tsx";
import "../styles/changes.css";
import "../styles/files.css";
import "../styles/git.css";

type Git = NonNullable<GitBody["git"]>;
/** Commits read at first, and with each "Show older". */
const PAGE = 300;
const ALL = "";

/** What the last act said, or why it was not done. */
type Said = { text: string; bad: boolean };

/** The Git pane: the branches and the history of the project's folder, whichever chat is open. `History` draws the commits of
 *  every branch (or of one) as a graph; a click opens one (`CommitView`), beside the graph when the pane is wide. `Branches`
 *  lists and changes the branches. The bar over both has the branch the folder is on, and Fetch, Pull and Push. It is read
 *  again after each act, when a turn or a slip ends, and when the window gets the focus: git is used elsewhere too.
 *  Nothing reaches the network unasked. */
export default function GitPane(p: {
  subscribe: (fn: (m: ChannelMsg) => void) => () => void;
  titles: Record<string, string>;
  /** opens the chat (or the feature) whose copy a branch is */
  onTask: (channel: string) => void;
}) {
  const { subscribe } = p;
  const [git, setGit] = useState<Git | null | undefined>(undefined); // undefined: not answered yet
  const [why, setWhy] = useState("");
  const [tab, setTab] = useState<"history" | "branches">("history");
  const [only, setOnly] = useState(ALL); // the branch whose history is shown
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState(""); // the commit shown
  const [doing, setDoing] = useState<GitAct["do"] | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [asked, setAsked] = useState<Asked>(null);
  const loader = useRef<Loader<Git | null> | null>(null);

  useEffect(() => {
    const l = new Loader<Git | null>(
      async () => {
        const query = `limit=${limit}&ref=${encodeURIComponent(only)}`;
        const r = await call<GitBody>(`/api/repo?${query}`);
        if (!r.ok) throw new Error(r.error);
        return r.body.git;
      },
      (g) => {
        setWhy("");
        setGit(g);
      },
      setWhy,
    );
    loader.current = l;
    l.poke();
    const poke = () => l.poke();
    const off = subscribe((m) => {
      if (m.type === "turn" || m.type === "decision" || m.type === "ask") poke();
    });
    window.addEventListener("focus", poke);
    return () => {
      off();
      window.removeEventListener("focus", poke);
      loader.current = null;
      l.stop();
    };
  }, [subscribe, only, limit]);

  // a branch that is gone has no history to show
  useEffect(() => {
    if (git && only !== ALL && !git.refs.some((r) => r.ref === only)) setOnly(ALL);
  }, [git, only]);

  /** Does `a`; false: it was not done (the bar says why). */
  const act = useCallback(async (a: GitAct): Promise<boolean> => {
    setDoing(a.do);
    setSaid(null);
    const r = await call<{ note: string; only?: number }>("/api/repo", jsonInit("POST", a));
    setDoing(null);
    if (r.ok && r.body.only && a.do === "delete") {
      const name = a.ref.replace("refs/heads/", "");
      const lost = `${count(r.body.only, "commit")} of ${name} ${r.body.only === 1 ? "is" : "are"}`;
      if (!window.confirm(`${lost} on no other branch. Delete it all the same?`)) return false;
      return act({ ...a, sure: true });
    }
    setSaid(r.ok ? { text: r.body.note, bad: false } : { text: r.error, bad: true });
    loader.current?.poke();
    return r.ok;
  }, []);

  const shut = useCallback(() => setOpen(""), []);

  const branch = git?.branch ?? null;
  const here = useMemo(
    () => git?.refs.find((r) => r.kind === "branch" && r.name === branch),
    [git, branch],
  );
  if (!git)
    return (
      <p className="work-none fl-none" role="status">
        {git === null
          ? "This project's folder is not a git repository of its own, so it has no history to show."
          : why || "Loading…"}
      </p>
    );

  const { ahead = 0, behind = 0 } = here?.follows ?? {};
  const locked = doing !== null;
  const push = () => {
    const to = here?.follows?.name ?? "the remote, as a new branch";
    const what = here?.follows ? count(ahead, "commit") : branch;
    if (window.confirm(`Push ${what} to ${to}? Everyone with access will see it.`))
      void act({ do: "push" });
  };
  const showBranch = (ref: string) => {
    setOnly(ref);
    setLimit(PAGE);
    setOpen("");
    setTab("history");
  };
  return (
    <div className="git">
      <header className="gt-bar">
        <h2 title="The branch your folder is on">
          <Icon name="git-branch" />
          <span>{branch ?? (git.head ? "on no branch" : "no commit yet")}</span>
        </h2>
        {git.remote && (
          <>
            <button
              type="button"
              className="ib named"
              disabled={locked}
              title="Fetch: ask the remote what is new. Your files stay as they are."
              onClick={() => void act({ do: "fetch" })}
            >
              <Icon name="refresh-cw" />
              <span>{doing === "fetch" ? "Fetching…" : "Fetch"}</span>
            </button>
            <button
              type="button"
              className="ib named"
              disabled={locked || !here?.follows || git.busy}
              title={
                here?.follows
                  ? `Pull: take the new commits of ${here.follows.name}`
                  : "Pull: this branch follows no remote one yet"
              }
              onClick={() => void act({ do: "pull" })}
            >
              <Icon name="arrow-down" />
              <span>{doing === "pull" ? "Pulling…" : behind ? `Pull ${behind}` : "Pull"}</span>
            </button>
            <button
              type="button"
              className="ib named"
              disabled={locked || !branch || (!!here?.follows && ahead === 0)}
              title={
                here?.follows
                  ? `Push: send your new commits to ${here.follows.name}`
                  : "Push: send this branch to the remote"
              }
              onClick={push}
            >
              <Icon name="arrow-up" />
              <span>{doing === "push" ? "Pushing…" : ahead ? `Push ${ahead}` : "Push"}</span>
            </button>
          </>
        )}
      </header>
      <div className="gt-tabs">
        <fieldset className="seg" aria-label="What to show">
          {(["history", "branches"] as const).map((t) => (
            <label key={t}>
              <input type="radio" name="git-tab" checked={tab === t} onChange={() => setTab(t)} />
              {t === "history" ? "History" : "Branches"}
            </label>
          ))}
        </fieldset>
        {tab === "history" && (
          <select
            aria-label="Whose history"
            value={only}
            onChange={(e) => showBranch(e.target.value)}
          >
            <option value={ALL}>All branches</option>
            {git.refs
              .filter((r) => r.kind !== "tag")
              .map((r) => (
                <option key={r.ref} value={r.ref}>
                  {r.name}
                </option>
              ))}
          </select>
        )}
      </div>
      {git.busy && (
        <p className="gt-say">
          An agent is working in your folder, or left a change that waits for your answer. Until
          then its branch cannot be changed.
        </p>
      )}
      {(said || why) && (
        <p
          className={said?.bad || why ? "gt-say bad" : "gt-say"}
          role={said?.bad ? "alert" : "status"}
        >
          <span>{said?.text ?? why}</span>
          <button
            type="button"
            className="ib"
            aria-label="Dismiss"
            onClick={() => {
              setSaid(null);
              setWhy("");
            }}
          >
            <Icon name="x" />
          </button>
        </p>
      )}
      {tab === "branches" ? (
        <Branches
          git={git}
          titles={p.titles}
          locked={locked}
          asked={asked}
          setAsked={setAsked}
          act={act}
          onShow={showBranch}
          onTask={p.onTask}
        />
      ) : (
        <div className="files" data-file={open === "" ? undefined : ""}>
          <History git={git} open={open} onOpen={setOpen} onMore={() => setLimit(limit + PAGE)} />
          {open === LEFT && <Uncommitted git={git} locked={locked} act={act} onClose={shut} />}
          {open !== "" && open !== LEFT && (
            <CommitView
              key={open}
              id={open}
              git={git}
              locked={locked}
              act={act}
              onOpen={setOpen}
              onBranch={(from, label) => {
                setAsked({ from, label });
                setTab("branches");
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
