/** The commands only the terminal has (`/quit`, `/keys`, `/chats`, `/model`, `/next`, `/fork`, `/export`) and Tab's completion; everything else typed with a `/` goes to the server. */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { AUTO, asEffort, DEFAULT_EFFORT, DEFAULT_MODEL, EFFORTS } from "../../core/domain.ts";
import type { Chat } from "../../core/wire.ts";
import { COMMANDS } from "../commands/table.ts";
import { asFormat, FORMATS } from "../export.ts";
import type { Client } from "./client.ts";
import type { Screen } from "./screen.ts";

/** The commands only the terminal has. */
const OWN = ["/quit", "/chats", "/model", "/keys", "/next", "/fork", "/export"];

/** The keys, as `/keys` lists them. */
const KEYS: readonly (readonly [string, string])[] = [
  ["Enter", "send; a turn is running: steer it"],
  ["Alt+Enter, Ctrl+Enter", "queue a follow-up for after this turn"],
  ["\\ then Enter", "a new line in the message (a paste too)"],
  ["Esc", "deny the waiting tool call, else stop the turn"],
  ["Ctrl+C", "clear the line; twice on an empty one: leave"],
  ["Ctrl+D", "leave, on an empty line"],
  ["Tab", "complete a / command or an @path"],
  ["Up, Down", "the messages sent before"],
  ["1-9, y, n", "a line of only that answers a waiting slip (Enter)"],
  ["/next", "run the queued follow-ups again, when a turn that failed or was stopped paused them"],
  [
    "/fork [n]",
    "a new chat from your n-th message back, that message in its line to edit and send",
  ],
];

/** `3h ago`, from unix seconds. */
function ago(at: number): string {
  if (at <= 0) return "no date";
  const s = Math.max(0, Math.round(Date.now() / 1000 - at));
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** What the commands ask of the chat they are typed in. */
export interface OwnHost {
  readonly client: Client;
  readonly screen: Screen;
  /** the chat now open */
  chat(): string;
  /** whole lines put on the screen */
  put(lines: string[]): void;
  note(text: string): void;
  fail(e: unknown): void;
  /** open another chat */
  open(chat: string): Promise<void>;
  /** text into the input, as a paste */
  paste(text: string): void;
  quit(): void;
}

export class OwnCommands {
  private readonly host: OwnHost;
  private model: string | undefined;
  private effort: string | undefined;

  constructor(host: OwnHost, pick: { model?: string; effort?: string }) {
    this.host = host;
    this.model = pick.model;
    this.effort = pick.effort;
  }

  /** The model and effort the human picked, as a request carries them. */
  picked(): { model?: string; effort?: string } {
    return {
      ...(this.model === undefined ? {} : { model: this.model }),
      ...(this.effort === undefined ? {} : { effort: this.effort }),
    };
  }

  /** The picks as the status line words them. */
  get label(): string {
    const { model = DEFAULT_MODEL, effort } = this;
    return `${model} ${effort ?? (model === AUTO ? AUTO : DEFAULT_EFFORT)}`;
  }

  /** `/quit`, `/chats`, `/model`, `/keys`, `/next`, `/fork`, `/export`: done here (true), or none of them (false). */
  async run(text: string): Promise<boolean> {
    const [cmd, ...args] = text.trim().split(/\s+/);
    if (cmd === "/quit") this.host.quit();
    else if (cmd === "/keys") {
      this.host.put(["", ...KEYS.map(([k, what]) => `  ${k.padEnd(22)}${what}`), ""]);
    } else if (cmd === "/chats") await this.chats(args[0]);
    else if (cmd === "/model") this.pick(args[0], args[1]);
    else if (cmd === "/next") await this.host.client.next(this.host.chat());
    else if (cmd === "/fork") await this.fork(args[0]);
    else if (cmd === "/export") await this.saved(args);
    else return false;
    return true;
  }

  /** `/fork [n]`: a new chat from your n-th message back (the last, by default), opened here with that message in the line. */
  private async fork(arg: string | undefined): Promise<void> {
    const { client, screen } = this.host;
    const back = arg === undefined ? 1 : Number(arg);
    if (!Number.isInteger(back) || back < 1) {
      screen.error("error: /fork [n]: n counts your messages back, from 1");
      return;
    }
    const sent = (await client.log(this.host.chat())).filter((m) => m.type === "human");
    const row = sent.at(-back)?.id;
    if (row === undefined) {
      screen.error(`error: there is no message ${back} back in this chat`);
      return;
    }
    const forked = await client.fork(this.host.chat(), row);
    await this.host.open(forked.channel);
    this.host.paste(forked.text);
  }

  /**
   * `/export [md|html] [--raw]`: the server makes the file, and it is saved in the folder the
   * chat works in (the web UI downloads it instead). The exit code of print mode: 0 saved, 1 not.
   */
  async saved(args: string[]): Promise<number> {
    const { client, screen } = this.host;
    let format = "md";
    let raw = false;
    for (const arg of args) {
      if (arg === "--raw") raw = true;
      else if (asFormat(arg) !== null) format = arg;
      else {
        screen.error(`error: usage: /export [${FORMATS.join("|")}] [--raw]`);
        return 1;
      }
    }
    try {
      const file = await client.export(this.host.chat(), format, raw);
      const where = path.join(client.repo, file.name);
      writeFileSync(where, file.body, "utf-8");
      this.host.note(
        `saved ${where}${raw ? " (not redacted: keep it to yourself)" : " (redacted: read it before you share it)"}`,
      );
      return 0;
    } catch (e) {
      this.host.fail(e);
      return 1;
    }
  }

  private pick(name: string | undefined, effort: string | undefined): void {
    if (effort !== undefined && effort !== AUTO && asEffort(effort) === null) {
      this.host.screen.error(`error: effort is one of ${[...EFFORTS, AUTO].join(", ")}`);
      return;
    }
    if (name !== undefined) this.model = name;
    if (effort !== undefined) this.effort = effort;
    this.host.note(`model and effort: ${this.label}`);
  }

  /** This folder's terminal chats that have a message in them, the newest first. */
  async earlier(): Promise<Chat[]> {
    return (await this.host.client.chats()).filter((c) => c.source === "tui" && c.title !== "");
  }

  /** `/chats` lists this folder's terminal chats; `/chats <n>` opens one. */
  private async chats(arg: string | undefined): Promise<void> {
    const rows = (await this.earlier()).slice(0, 15);
    if (arg !== undefined) {
      const row = rows[Number(arg) - 1];
      if (row === undefined) this.host.screen.error(`error: no chat ${arg}: /chats lists them`);
      else await this.host.open(row.id);
      return;
    }
    this.host.put([
      "",
      ...(rows.length === 0 ? ["  no terminal chat in this folder yet"] : []),
      ...rows.map(
        (c, i) =>
          `${c.id === this.host.chat() ? "*" : " "} ${String(i + 1).padStart(2)}  ${c.title}  · ${ago(c.updated)}${c.running ? " · running" : ""}`,
      ),
      "",
    ]);
  }

  /** Tab: a `/` command, or the path after an `@`. */
  async complete(): Promise<void> {
    const { screen } = this.host;
    const line = screen.line;
    const at = screen.cursor;
    const before = line.slice(0, at);
    const after = line.slice(at);
    try {
      const mention = /@(\S*)$/.exec(before);
      if (mention !== null) {
        const files = await this.host.client.files(mention[1]);
        if (screen.line !== line) return; // typed meanwhile
        const head = before.slice(0, before.length - mention[0].length);
        if (files.length === 1) this.fill(`${head}@${files[0]} `, after);
        else if (files.length > 1) this.host.note(files.slice(0, 15).join("  "));
        return;
      }
      if (!/^\/\S*$/.test(before)) return;
      const names = [...new Set([...OWN, ...COMMANDS.map((r) => r[0])])].filter((n) =>
        n.startsWith(before),
      );
      if (names.length === 1) return this.fill(`${names[0]} `, after);
      let common = names[0] ?? "";
      for (const n of names) while (!n.startsWith(common)) common = common.slice(0, -1);
      if (common.length > before.length) this.fill(common, after);
      else if (names.length > 1) this.host.note(names.join("  "));
    } catch (e) {
      this.host.fail(e);
    }
  }

  private fill(head: string, after: string): void {
    this.host.screen.setLine(head + after, head.length);
  }
}
