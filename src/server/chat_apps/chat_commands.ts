import type { SlipMessage } from "../../core/wire.ts";
import { splitFirstWord } from "../commands/part.ts";
import { SLIP } from "../lines.ts";
import type { Project } from "../project.ts";
import type { Account } from "./bot_file.ts";
import type { Hub } from "./hub.ts";
import { repoKeyOf } from "./slip_book.ts";

export const ASCII_DIGITS = /^[0-9]+$/;

const OWNER_COMMANDS = "commands are for the owner of this bot";

export interface PendingReject {
  readonly project: Project;
  readonly slip: SlipMessage;
}

export interface ChatCommandsHost {
  hello(): string | null;
  stop(chat: string): boolean;
  speak(project: Project, chat: string, text: string): Promise<void>;
  takePendingReject(chat: string): PendingReject | undefined;
}

export interface TypedCommand {
  readonly project: Project;
  readonly chat: string;
  readonly text: string;
  readonly seat: "member" | "owner";
  readonly account: Account | null;
}

interface CommandCall {
  readonly project: Project;
  readonly chat: string;
  readonly arg: string;
  readonly account: Account | null;
  readonly say: (text: string) => Promise<void>;
}

interface BridgeCommand {
  readonly forMembers: boolean;
  readonly takes?: (arg: string) => boolean;
  readonly run: (call: CommandCall) => Promise<void>;
}

export class ChatCommands {
  private readonly hub: Hub;
  private readonly host: ChatCommandsHost;
  private readonly table: Readonly<Record<string, BridgeCommand>>;

  constructor(hub: Hub, host: ChatCommandsHost) {
    this.hub = hub;
    this.host = host;
    this.table = {
      "/start": {
        forMembers: true,
        takes: (): boolean => host.hello() !== null,
        run: ({ say }: CommandCall): Promise<void> => say(host.hello() ?? ""),
      },
      "/repo": {
        forMembers: false,
        run: ({ say, arg, account }: CommandCall): Promise<void> =>
          say(this.switchRepo(arg, account?.name)),
      },
      "/stop": {
        forMembers: true,
        run: ({ say, chat }: CommandCall): Promise<void> =>
          say(host.stop(chat) ? "stopping" : "nothing is running here"),
      },
      "/steer": {
        forMembers: false,
        takes: (arg: string): boolean => arg !== "",
        run: ({ project, chat, arg }: CommandCall): Promise<void> => host.speak(project, chat, arg),
      },
    };
  }

  async run({ project, chat, text, seat, account }: TypedCommand): Promise<void> {
    const say = (notice: string): Promise<void> => project.channels.notify(chat, notice);
    const [word, rest] = splitFirstWord(text);
    const arg: string = rest.trim();
    const command: BridgeCommand | undefined = this.table[word];
    const ownCommand: BridgeCommand | null =
      command !== undefined && (command.takes?.(arg) ?? true) ? command : null;
    if (seat === "member" && !ownCommand?.forMembers) {
      await say(OWNER_COMMANDS);
      return;
    }
    const pending: PendingReject | undefined = this.host.takePendingReject(chat);
    if (pending !== undefined) {
      const target: string = SLIP[pending.slip.kind].named ? ` ${pending.slip.channel}` : "";
      await say(`not rejected: \`/reject${target} <what to change>\``);
    }
    if (ownCommand) await ownCommand.run({ project, chat, arg, account, say });
    else {
      const options: { admin: boolean } | undefined = account
        ? { admin: account.admin }
        : undefined;
      await this.hub.command(project, text, chat, options);
    }
  }

  private switchRepo(arg: string, user?: string): string {
    const repos: string[] = this.hub.knownRepos(user);
    const current: string = repoKeyOf(this.hub.currentProject(user));
    if (repos.length === 0) return "no projects yet";
    if (!arg) {
      const rows: string[] = repos.map(
        (repo, index) => `${index + 1}. ${repo}${repo === current ? " (now)" : ""}`,
      );
      return `projects (\`/repo <n>\` switches):\n${rows.join("\n")}`;
    }
    if (!ASCII_DIGITS.test(arg) || Number(arg) < 1 || Number(arg) > repos.length) {
      return `usage: /repo <1..${repos.length}>`;
    }
    this.hub.switchRepo(repos[Number(arg) - 1], user);
    return `now in ${repos[Number(arg) - 1]}`;
  }
}
