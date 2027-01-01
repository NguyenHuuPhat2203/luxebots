/**
 * Slash commands typed in the chat box: harness-level, never sent to an agent as typed.
 * Each area (auth, settings, the lobby's context window, a feature's gates, the inbox, the
 * routines, the retro and the scorecard, the log and the agents' memory, the chat
 * apps' bots) is a `Part` that holds only what it touches; `Commands` runs one line through
 * the parts and keeps the policy that is the same for all of them.
 */

import { chatSource } from "../../core/uilog.ts";
import { isAbort } from "../../std/aio.ts";
import { errorText } from "../../std/compat.ts";
import { type AppCommand, type Call, type Part, partition, type Say } from "./part.ts";
import { ADMIN, appBarred, HELP, MOBILE_COMMANDS, ROUTE } from "./table.ts";

export class Commands {
  private readonly table = new Map<string, Part[string]>();
  private readonly notify: (chat: string, text: string) => Promise<void>;
  private readonly apps: ReadonlyMap<string, AppCommand>;

  /**
   * `notify(chat, text)` answers in that chat (a call's own `say` answers elsewhere);
   * `apps` = the chat apps by name (none on a company server: a bot per user), for the
   * chat an app's text comes from. A command is in one part only.
   */
  constructor(
    parts: readonly Part[],
    notify: (chat: string, text: string) => Promise<void>,
    apps: ReadonlyMap<string, AppCommand> = new Map(),
  ) {
    for (const part of parts) {
      for (const [cmd, run] of Object.entries(part)) {
        if (this.table.has(cmd)) throw new Error(`${cmd} is in two parts`);
        this.table.set(cmd, run);
      }
    }
    this.notify = notify;
    this.apps = apps;
  }

  /** The commands the parts hold, as typed (`/login`). */
  names(): string[] {
    return [...this.table.keys()];
  }

  /**
   * Where the command was typed decides what it may do: from a chat app's bridge `/logout`
   * and the apps' commands are refused; `ADMIN` ones are for the admin; a word that is no
   * command shows `HELP`; a command that fails says so in the chat. True when the command
   * ran to its end, so a caller can tell a refusal from a reply without reading its words.
   */
  async run(text: string, call: Call): Promise<boolean> {
    const [cmd, arg] = partition(text.trim());
    const say: Say = call.say ?? ((t) => this.notify(call.chat, t));

    try {
      const source = chatSource(call.chat, this.apps.keys());
      const origin = call.via === "app" && source !== null ? this.apps.get(source) : undefined;
      const run = this.table.get(cmd);
      // typed in an app's chat `/logout` and the apps' commands would sign the harness out or put
      // a token on its servers; a secret was refused before it got here and is not worded here
      if (call.via === "mobile" && !MOBILE_COMMANDS.includes(cmd)) {
        await say(`${cmd} is not allowed from mobile`);
      } else if (origin && appBarred(cmd, this.apps.keys())) {
        await say(`${cmd}: ${ROUTE} (keys stay off ${origin.label})`);
      } else if (ADMIN.includes(cmd) && !call.admin) {
        await say(`${cmd} is for this server's admin`);
      } else if (run) {
        return (await run(arg.trim(), { ...call, say })) !== false;
      } else {
        await say(HELP);
      }
    } catch (e) {
      if (isAbort(e)) throw e;
      // surface CLI/auth problems to the human
      await say(`${cmd} failed: ${errorText(e)}`);
    }
    return false;
  }
}
