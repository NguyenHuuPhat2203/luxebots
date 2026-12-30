import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { GitAct, GitBody } from "../../src/core/wire.ts";
import { jsonInit, request } from "./api.ts";
import { Loader } from "./change_view.ts";
import { count } from "./format.ts";
import type { Subscribe } from "./shared.tsx";

export type Git = NonNullable<GitBody["git"]>;
const COMMITS_PER_PAGE = 300;
export const ALL = "";

const gitReloaders = new Set<() => void>();

type Said = { text: string; bad: boolean };

export type GitRead = {
  git: Git | null | undefined;
  why: string;
  only: string;
  show: (ref: string) => void;
  more: () => void;
  doing: GitAct["do"] | null;
  said: Said | null;
  act: (action: GitAct) => Promise<boolean>;
  dismiss: () => void;
};

type History = {
  git: Git | null | undefined;
  why: string;
  setWhy: Dispatch<SetStateAction<string>>;
};

async function askGit(only: string, limit: number): Promise<Git | null> {
  const reply = await request<GitBody>(`/api/repo?limit=${limit}&ref=${encodeURIComponent(only)}`);
  if (!reply.ok) throw new Error(reply.error);
  return reply.body.git;
}

const unlessSame =
  (next: Git | null) =>
  (previous: Git | null | undefined): Git | null =>
    previous !== undefined && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;

function useGitHistory(subscribe: Subscribe, only: string, limit: number): History {
  const [git, setGit] = useState<Git | null | undefined>(undefined);
  const [why, setWhy] = useState("");
  useEffect(() => {
    const loader = new Loader<Git | null>(
      () => askGit(only, limit),
      (loaded) => {
        setWhy("");
        setGit(unlessSame(loaded));
      },
      setWhy,
    );
    const poke = (): void => loader.poke();
    poke();
    gitReloaders.add(poke);
    const unsubscribe = subscribe((message) => {
      if (message.type === "turn" || message.type === "decision" || message.type === "ask") poke();
    });
    window.addEventListener("focus", poke);
    return () => {
      unsubscribe();
      gitReloaders.delete(poke);
      window.removeEventListener("focus", poke);
      loader.stop();
    };
  }, [subscribe, only, limit]);
  return { git, why, setWhy };
}

type Acting = Pick<GitRead, "doing" | "said" | "act"> & { forget: () => void };

function lostCommitsQuestion(ref: string, lost: number): string {
  const name = ref.replace("refs/heads/", "");
  const verb = lost === 1 ? "is" : "are";
  return `${count(lost, "commit")} of ${name} ${verb} on no other branch. Delete it all the same?`;
}

function useGitActions(): Acting {
  const [doing, setDoing] = useState<GitAct["do"] | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const act = useCallback(async (action: GitAct): Promise<boolean> => {
    setDoing(action.do);
    setSaid(null);
    const reply = await request<{ note: string; only?: number }>(
      "/api/repo",
      jsonInit("POST", action),
    );
    setDoing(null);
    if (reply.ok && reply.body.only && action.do === "delete") {
      if (!window.confirm(lostCommitsQuestion(action.ref, reply.body.only))) return false;
      return act({ ...action, sure: true });
    }
    setSaid(reply.ok ? { text: reply.body.note, bad: false } : { text: reply.error, bad: true });
    for (const poke of gitReloaders) poke();
    return reply.ok;
  }, []);
  const forget = useCallback(() => setSaid(null), []);
  return useMemo(() => ({ doing, said, act, forget }), [doing, said, act, forget]);
}

export function useGit(subscribe: Subscribe): GitRead {
  const [only, setOnly] = useState(ALL);
  const [limit, setLimit] = useState(COMMITS_PER_PAGE);
  const { git, why, setWhy } = useGitHistory(subscribe, only, limit);
  const { doing, said, act, forget } = useGitActions();

  useEffect(() => {
    if (git && only !== ALL && !git.refs.some((candidate) => candidate.ref === only)) setOnly(ALL);
  }, [git, only]);

  const show = useCallback((ref: string) => {
    setOnly(ref);
    setLimit(COMMITS_PER_PAGE);
  }, []);
  const more = useCallback(() => setLimit((previous) => previous + COMMITS_PER_PAGE), []);
  const dismiss = useCallback(() => {
    forget();
    setWhy("");
  }, [forget, setWhy]);
  return useMemo(
    () => ({ git, why, only, show, more, doing, said, act, dismiss }),
    [git, why, only, show, more, doing, said, act, dismiss],
  );
}
