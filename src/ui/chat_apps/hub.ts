/** What the server lends a chat app's bridge: the projects and the commands. */
import type { Toolkit } from "../../core/domain.ts";
import type { Project } from "../project.ts";
import type { Account } from "./bot_file.ts";

/** What the server lends the bridge: it owns the projects and the commands. */
export interface Hub {
  current: (user?: string) => Project; // the project the web UI shows (per user on a company server)
  projects: () => Iterable<Project>; // every project built, whose messages to follow
  command: (p: Project, text: string, chat: string, opts?: { admin?: boolean }) => Promise<void>;
  known: (user?: string) => string[]; // the repos /repo can switch to
  switch: (ws: string, user?: string) => void;
  loggedIn: () => Promise<boolean>;
  changed: () => void; // requests, allow or names changed, or a command changed the config
  /** Company server: looks up a registered server user; undefined on a personal install. */
  user?: (name: string) => Account | null;
  /** Company server: the readonly kit agents get when no editor lends tools (`NO_TOOLS`). */
  nothing?: Toolkit;
}
