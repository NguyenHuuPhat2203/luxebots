/** The `/` commands a chat app's bridge answers itself (`/start`, `/repo`, `/stop`, `/steer`); every other word goes to the project's `Commands`. */

import type { SlipMessage } from "../../core/wire.ts";
import { resolveReal } from "../../std/compat.ts";
import { partition } from "../commands/part.ts";
import { SLIP } from "../lines.ts";
import type { Project } from "../project.ts";
import type { Account } from "./bot_file.ts";
import type { Hub } from "./hub.ts";

// ponytail: ASCII digits only (Python's isdigit also takes other scripts); widen if a user types them
export const ASCII_DIGITS = /^[0-9]+$/;

/** What a member's DM is told for a command that is not one marked `member`. */
const OWNER_COMMANDS = "commands are for the owner of this bot";

/** What the commands need of the bridge they are typed in. */
export interface ChatHost {
  /** `/start`'s answer; null where the app has no such command */
  hello(): string | null;
  /** cancels the chat's running turn; false when none runs */
  stop(chat: string): boolean;
  /** words for the chat's developer, as if typed */
  speak(p: Project, chat: string, text: string): Promise<void>;
  /** the Reject reason the chat was waiting for, now dropped: its slip */
  dropReason(chat: string): [Project, SlipMessage] | undefined;
}

/** What a command the bridge answers itself is given. */
interface Call {
  p: Project;
  chat: string;
  arg: string; // trimmed
  account: Account | null;
  say: (text: string) => Promise<void>;
}

/** `member`: a member's DM takes it too; `takes`: whether it is this command for `arg` (default always), else it goes on to the project's commands. */
interface Slash {
  readonly member: boolean;
  readonly takes?: (arg: string) => boolean;
  readonly run: (call: Call) => Promise<void>;
}

export class ChatCommands {
  private readonly hub: Hub;
  private readonly host: ChatHost;
  private readonly table: Readonly<Record<string, Slash>>;

  constructor(hub: Hub, host: ChatHost) {
    this.hub = hub;
    this.host = host;
    this.table = {
      "/start": {
        member: true,
        takes: () => host.hello() !== null,
        run: ({ say }) => say(host.hello() ?? ""),
      },
      "/repo": {
        member: false,
        run: ({ say, arg, account }) => say(this.repo(arg, account?.name)),
      },
      "/stop": {
        member: true,
        run: ({ say, chat }) => say(host.stop(chat) ? "stopping" : "nothing is running here"),
      },
      "/steer": {
        member: false,
        takes: (arg) => arg !== "",
        run: ({ p, chat, arg }) => host.speak(p, chat, arg),
      },
    };
  }

  /** A `/` command typed in a chat: a member's DM takes only the commands marked `member`; otherwise a pending Reject reason is dropped, then the command runs. */
  async run(
    p: Project,
    chat: string,
    text: string,
    member: boolean,
    account: Account | null,
  ): Promise<void> {
    const say = (t: string) => p.channels.notify(chat, t);
    const [cmd, rest] = partition(text);
    const arg = rest.trim();
    const row = this.table[cmd];
    const mine = row !== undefined && (row.takes?.(arg) ?? true);
    if (member && !(mine && row.member)) {
      await say(OWNER_COMMANDS);
      return;
    }
    const reason = this.host.dropReason(chat);
    if (reason !== undefined) {
      const how = SLIP[reason[1].kind].named ? ` ${reason[1].channel}` : "";
      await say(`not rejected: \`/reject${how} <what to change>\``);
    }
    if (mine) await row.run({ p, chat, arg, account, say });
    else await this.hub.command(p, text, chat, account ? { admin: account.admin } : undefined);
  }

  private repo(arg: string, user?: string): string {
    const repos = this.hub.known(user);
    const cur = this.hub.current(user);
    const now = cur.workspace || resolveReal(cur.repo);
    if (repos.length === 0) return "no projects yet";
    if (!arg) {
      const rows = repos.map((r, i) => `${i + 1}. ${r}${r === now ? " (now)" : ""}`);
      return `projects (\`/repo <n>\` switches):\n${rows.join("\n")}`;
    }
    if (!ASCII_DIGITS.test(arg) || Number(arg) < 1 || Number(arg) > repos.length) {
      return `usage: /repo <1..${repos.length}>`;
    }
    this.hub.switch(repos[Number(arg) - 1], user);
    return `now in ${repos[Number(arg) - 1]}`;
  }
}
