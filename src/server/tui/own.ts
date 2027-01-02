import { writeFileSync } from "node:fs";
import path from "node:path";
import { AUTO, asEffort, DEFAULT_EFFORT, DEFAULT_MODEL, EFFORTS } from "../../core/domain.ts";
import type { ChatListing } from "../../core/wire.ts";
import { COMMANDS } from "../commands/table.ts";
import { asFormat, FORMATS } from "../export.ts";
import type { Client, ExportedFile, ExportOptions } from "./client.ts";
import type { Screen } from "./screen.ts";

const KEY_HELP: readonly { keys: string; does: string }[] = [
  { keys: "Enter", does: "send; a turn is running: steer it" },
  { keys: "Alt+Enter, Ctrl+Enter", does: "queue a follow-up for after this turn" },
  { keys: "\\ then Enter", does: "a new line in the message (a paste too)" },
  { keys: "Esc", does: "deny the waiting tool call, else stop the turn" },
  { keys: "Ctrl+C", does: "clear the line; twice on an empty one: leave" },
  { keys: "Ctrl+D", does: "leave, on an empty line" },
  { keys: "Tab", does: "complete a / command or an @path" },
  { keys: "Up, Down", does: "the messages sent before" },
  { keys: "1-9, y, n", does: "a line of only that answers a waiting slip (Enter)" },
  {
    keys: "/next",
    does: "run the queued follow-ups again, when a turn that failed or was stopped paused them",
  },
  {
    keys: "/fork [n]",
    does: "a new chat from your n-th message back, that message in its line to edit and send",
  },
];
const KEY_COLUMN_WIDTH = 22;
const LISTED_CHATS = 15;
const LISTED_FILES = 15;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86_400;
const JUST_NOW_UNDER_S = 90;
const MINUTES_UNDER_S = 5400;
const HOURS_UNDER_S = 129_600;

function relativeTime(atSeconds: number): string {
  if (atSeconds <= 0) return "no date";
  const age: number = Math.max(0, Math.round(Date.now() / 1000 - atSeconds));
  if (age < JUST_NOW_UNDER_S) return "just now";
  if (age < MINUTES_UNDER_S) return `${Math.round(age / SECONDS_PER_MINUTE)}m ago`;
  if (age < HOURS_UNDER_S) return `${Math.round(age / SECONDS_PER_HOUR)}h ago`;
  return `${Math.round(age / SECONDS_PER_DAY)}d ago`;
}

function commonPrefix(names: string[]): string {
  let common: string = names[0] ?? "";
  for (const name of names) {
    while (!name.startsWith(common)) common = common.slice(0, -1);
  }
  return common;
}

export interface OwnHost {
  readonly client: Client;
  readonly screen: Screen;
  chat(): string;
  showLines(lines: string[]): void;
  note(text: string): void;
  fail(error: unknown): void;
  open(chat: string): Promise<void>;
  paste(text: string): void;
  quit(): void;
}

export interface ModelChoice {
  model?: string;
  effort?: string;
}

type OwnCommand = (args: string[]) => unknown;

export class OwnCommands {
  private readonly host: OwnHost;
  private model: string | undefined;
  private effort: string | undefined;
  private readonly commands: ReadonlyMap<string, OwnCommand>;

  constructor(host: OwnHost, choice: ModelChoice) {
    this.host = host;
    this.model = choice.model;
    this.effort = choice.effort;
    this.commands = new Map<string, OwnCommand>([
      ["/quit", (): void => this.host.quit()],
      ["/chats", ([number]: string[]): Promise<void> => this.chats(number)],
      ["/model", ([name, effort]: string[]): void => this.pickModel(name, effort)],
      ["/keys", (): void => this.showKeys()],
      ["/next", (): Promise<void> => this.host.client.next(this.host.chat())],
      ["/fork", ([back]: string[]): Promise<void> => this.fork(back)],
      ["/export", (args: string[]): Promise<boolean> => this.exportToFile(args)],
    ]);
  }

  picked(): ModelChoice {
    return {
      ...(this.model === undefined ? {} : { model: this.model }),
      ...(this.effort === undefined ? {} : { effort: this.effort }),
    };
  }

  get label(): string {
    const { model = DEFAULT_MODEL, effort } = this;
    return `${model} ${effort ?? (model === AUTO ? AUTO : DEFAULT_EFFORT)}`;
  }

  async run(text: string): Promise<boolean> {
    const [name, ...args] = text.trim().split(/\s+/);
    const command: OwnCommand | undefined = this.commands.get(name);
    if (command === undefined) return false;
    await command(args);
    return true;
  }

  private showKeys(): void {
    const rows: string[] = KEY_HELP.map(
      ({ keys, does }): string => `  ${keys.padEnd(KEY_COLUMN_WIDTH)}${does}`,
    );
    this.host.showLines(["", ...rows, ""]);
  }

  private async fork(argument: string | undefined): Promise<void> {
    const { client, screen } = this.host;
    const back: number = argument === undefined ? 1 : Number(argument);
    if (!Number.isInteger(back) || back < 1) {
      screen.error("error: /fork [n]: n counts your messages back, from 1");
      return;
    }
    const sent = (await client.log(this.host.chat())).filter(
      (message): boolean => message.type === "human",
    );
    const row: number | undefined = sent.at(-back)?.id;
    if (row === undefined) {
      screen.error(`error: there is no message ${back} back in this chat`);
      return;
    }
    const forked = await client.fork(this.host.chat(), row);
    await this.host.open(forked.channel);
    this.host.paste(forked.text);
  }

  private exportOptions(args: string[]): ExportOptions | null {
    const options: ExportOptions = { format: "md", raw: false };
    for (const argument of args) {
      if (argument === "--raw") options.raw = true;
      else if (asFormat(argument) !== null) options.format = argument;
      else return null;
    }
    return options;
  }

  async exportToFile(args: string[]): Promise<boolean> {
    const { client, screen } = this.host;
    const options: ExportOptions | null = this.exportOptions(args);
    if (options === null) {
      screen.error(`error: usage: /export [${FORMATS.join("|")}] [--raw]`);
      return false;
    }
    try {
      const file: ExportedFile = await client.export(this.host.chat(), options);
      const destination: string = path.join(client.repo, file.name);
      writeFileSync(destination, file.body, { encoding: "utf-8", flag: "wx" });
      const caution: string = options.raw
        ? " (not redacted: keep it to yourself)"
        : " (redacted: read it before you share it)";
      this.host.note(`saved ${destination}${caution}`);
      return true;
    } catch (error) {
      this.host.fail(error);
      return false;
    }
  }

  private pickModel(name: string | undefined, effort: string | undefined): void {
    if (effort !== undefined && effort !== AUTO && asEffort(effort) === null) {
      this.host.screen.error(`error: effort is one of ${[...EFFORTS, AUTO].join(", ")}`);
      return;
    }
    if (name !== undefined) this.model = name;
    if (effort !== undefined) this.effort = effort;
    this.host.note(`model and effort: ${this.label}`);
  }

  async earlier(): Promise<ChatListing[]> {
    return (await this.host.client.chats()).filter(
      (chat: ChatListing): boolean => chat.source === "tui" && chat.title !== "",
    );
  }

  private chatRow(chat: ChatListing, index: number): string {
    const mark: string = chat.id === this.host.chat() ? "*" : " ";
    const number: string = String(index + 1).padStart(2);
    const running: string = chat.running ? " · running" : "";
    return `${mark} ${number}  ${chat.title}  · ${relativeTime(chat.updatedAt)}${running}`;
  }

  private async chats(argument: string | undefined): Promise<void> {
    const chats: ChatListing[] = (await this.earlier()).slice(0, LISTED_CHATS);
    if (argument !== undefined) {
      const chosen: ChatListing | undefined = chats[Number(argument) - 1];
      if (chosen === undefined) {
        this.host.screen.error(`error: no chat ${argument}: /chats lists them`);
      } else await this.host.open(chosen.id);
      return;
    }
    const rows: string[] = chats.map((chat: ChatListing, index: number): string =>
      this.chatRow(chat, index),
    );
    const listed: string[] = rows.length === 0 ? ["  no terminal chat in this folder yet"] : rows;
    this.host.showLines(["", ...listed, ""]);
  }

  private async completePath(mention: RegExpExecArray, after: string): Promise<void> {
    const { screen } = this.host;
    const line: string = screen.line;
    const files: string[] = await this.host.client.files(mention[1]);
    if (screen.line !== line) return;
    const head: string = mention.input.slice(0, mention.index);
    if (files.length === 1) this.fill(`${head}@${files[0]} `, after);
    else if (files.length > 1) this.host.note(files.slice(0, LISTED_FILES).join("  "));
  }

  private completeCommand(before: string, after: string): void {
    const names: string[] = [
      ...new Set([...this.commands.keys(), ...COMMANDS.map((row): string => row[0])]),
    ].filter((name: string): boolean => name.startsWith(before));
    if (names.length === 1) {
      this.fill(`${names[0]} `, after);
      return;
    }
    const common: string = commonPrefix(names);
    if (common.length > before.length) this.fill(common, after);
    else if (names.length > 1) this.host.note(names.join("  "));
  }

  async complete(): Promise<void> {
    const { screen } = this.host;
    const before: string = screen.line.slice(0, screen.cursor);
    const after: string = screen.line.slice(screen.cursor);
    try {
      const mention: RegExpExecArray | null = /@(\S*)$/.exec(before);
      if (mention !== null) await this.completePath(mention, after);
      else if (/^\/\S*$/.test(before)) this.completeCommand(before, after);
    } catch (error) {
      this.host.fail(error);
    }
  }

  private fill(head: string, after: string): void {
    this.host.screen.setLine(head + after, head.length);
  }
}
