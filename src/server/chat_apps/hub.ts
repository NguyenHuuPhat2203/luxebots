import type { Toolkit } from "../../core/domain.ts";
import type { Project } from "../project.ts";
import type { Account } from "./bot_file.ts";

export interface Hub {
  current: (user?: string) => Project;
  projects: () => Iterable<Project>;
  command: (
    project: Project,
    text: string,
    chat: string,
    options?: { admin?: boolean },
  ) => Promise<void>;
  known: (user?: string) => string[];
  switch: (workspace: string, user?: string) => void;
  loggedIn: () => Promise<boolean>;
  changed: () => void;
  user?: (name: string) => Account | null;
  nothing?: Toolkit;
}
