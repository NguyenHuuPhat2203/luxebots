// The branches and the newest commits of the project's folder, as the Git pane and the Git graph read them.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChannelMessage, GitAct, GitBody } from "../../src/core/wire.ts";
import { request, jsonInit } from "./api.ts";
import { Loader } from "./change_view.ts";
import { count } from "./format.ts";

export type Git = NonNullable<GitBody["git"]>;
/** Commits read at first, and with each "Show older". */
const PAGE = 300;
/** Every branch, where one would be named. */
export const ALL = "";

/** Reads again, for each one that is on screen: what one of them did shows in the others too. */
const gitReloaders = new Set<() => void>();

/** `git` is undefined until it was answered, null when the folder is no git repository of its own; `only` is the branch whose
 *  history it is. It is read again after each `act`, when a turn or a slip ends, and when the window gets the focus: git is
 *  used elsewhere too. Nothing reaches the network unasked. */
export function useGit(subscribe: (fn: (m: ChannelMessage) => void) => () => void) {
  const [git, setGit] = useState<Git | null | undefined>(undefined);
  const [why, setWhy] = useState("");
  const [only, setOnly] = useState(ALL);
  const [limit, setLimit] = useState(PAGE);
  const [doing, setDoing] = useState<GitAct["do"] | null>(null);
  /** what the last act said, or why it was not done */
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const loader = useRef<Loader<Git | null> | null>(null);

  useEffect(() => {
    const l = new Loader<Git | null>(
      async () => {
        const query = `limit=${limit}&ref=${encodeURIComponent(only)}`;
        const r = await request<GitBody>(`/api/repo?${query}`);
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
    const poke = () => l.poke();
    poke();
    gitReloaders.add(poke);
    const off = subscribe((m) => {
      if (m.type === "turn" || m.type === "decision" || m.type === "ask") poke();
    });
    window.addEventListener("focus", poke);
    return () => {
      off();
      gitReloaders.delete(poke);
      window.removeEventListener("focus", poke);
      loader.current = null;
      l.stop();
    };
  }, [subscribe, only, limit]);

  // a branch that is gone has no history to show
  useEffect(() => {
    if (git && only !== ALL && !git.refs.some((r) => r.ref === only)) setOnly(ALL);
  }, [git, only]);

  /** Does `a`; false: it was not done (`said` has the reason). */
  const act = useCallback(async (a: GitAct): Promise<boolean> => {
    setDoing(a.do);
    setSaid(null);
    const r = await request<{ note: string; only?: number }>("/api/repo", jsonInit("POST", a));
    setDoing(null);
    if (r.ok && r.body.only && a.do === "delete") {
      const name = a.ref.replace("refs/heads/", "");
      const lost = `${count(r.body.only, "commit")} of ${name} ${r.body.only === 1 ? "is" : "are"}`;
      if (!window.confirm(`${lost} on no other branch. Delete it all the same?`)) return false;
      return act({ ...a, sure: true });
    }
    setSaid(r.ok ? { text: r.body.note, bad: false } : { text: r.error, bad: true });
    for (const poke of gitReloaders) poke();
    return r.ok;
  }, []);
  /** Shows the history of `ref`, of every branch for `ALL`. */
  const show = useCallback((ref: string) => {
    setOnly(ref);
    setLimit(PAGE);
  }, []);
  const more = useCallback(() => setLimit((n) => n + PAGE), []);
  const dismiss = useCallback(() => {
    setSaid(null);
    setWhy("");
  }, []);
  return { git, why, only, show, more, doing, said, act, dismiss };
}

export type GitRead = ReturnType<typeof useGit>;
