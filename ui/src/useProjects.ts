import { useCallback, useEffect, useState } from "react";
import type { ProjectRow } from "../../src/core/wire.ts";
import { post, request } from "./api.ts";
import { repoName } from "./dock.ts";
import { usePoll } from "./shared.tsx";

const PROJECTS_POLL_MS: number = 5000;

export type Projects = {
  rows: ProjectRow[];
  refusal: string;
  clearRefusal: () => void;
  pick: (repo: string) => Promise<boolean>;
  remove: (repo: string) => Promise<void>;
};

export function useProjects(): Projects {
  const [rows, setRows] = useState<ProjectRow[]>([]);
  const [refusal, setRefusal] = useState("");
  const load = useCallback(async (): Promise<void> => {
    const reply = await request<ProjectRow[]>("/api/projects");
    if (reply.ok) setRows(reply.body);
  }, []);
  useEffect(() => void load(), [load]);
  usePoll(load, PROJECTS_POLL_MS);
  const pick = async (repo: string): Promise<boolean> => {
    const reply = await post("/api/project", { repo });
    setRefusal(reply.ok ? "" : reply.error);
    return reply.ok;
  };
  const remove = async (repo: string): Promise<void> => {
    const question = `Take ${repoName(repo)} off the list? Its folder and its tasks stay as they are: add the folder again and they are back. Until then its routines do not run.`;
    if (!confirm(question)) return;
    const reply = await post("/api/projects/remove", { repo });
    setRefusal(reply.ok ? "" : reply.error);
    void load();
  };
  return { rows, refusal, clearRefusal: (): void => setRefusal(""), pick, remove };
}
