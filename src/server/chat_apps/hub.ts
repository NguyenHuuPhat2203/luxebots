import type { Toolkit } from "../../core/domain.ts";
import type { Project } from "../project.ts";
import type { Account } from "./bot_file.ts";

export interface Hub {
  currentProject: (user?: string) => Project;
  projects: () => Iterable<Project>;
  command: (
    project: Project,
    text: string,
    chat: string,
    options?: { admin?: boolean },
  ) => Promise<void>;
  knownRepos: (user?: string) => string[];
  switchRepo: (workspace: string, user?: string) => void;
  loggedIn: () => Promise<boolean>;
  changed: () => void;
  serverUser?: (name: string) => Account | null;
  noToolsKit?: Toolkit;
}
