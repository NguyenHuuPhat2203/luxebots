import { chatSource } from "../../core/uilog.ts";
import { isAbort } from "../../std/aio.ts";
import { errorText } from "../../std/errors.ts";
import {
  type AppCommand,
  type Call,
  type CommandHandler,
  type Part,
  type Say,
  splitFirstWord,
} from "./part.ts";
import { ADMIN_COMMANDS, appBarred, HELP, MOBILE_COMMANDS, TYPE_IN_WEB_UI } from "./table.ts";

export class Commands {
  private readonly handlers: Map<string, CommandHandler> = new Map();
  private readonly notify: (chat: string, text: string) => Promise<void>;
  private readonly apps: ReadonlyMap<string, AppCommand>;

  constructor(
    parts: readonly Part[],
    notify: (chat: string, text: string) => Promise<void>,
    apps: ReadonlyMap<string, AppCommand> = new Map(),
  ) {
    for (const part of parts) {
      for (const [name, handler] of Object.entries(part)) {
        if (this.handlers.has(name)) throw new Error(`${name} is in two parts`);
        this.handlers.set(name, handler);
      }
    }
    this.notify = notify;
    this.apps = apps;
  }

  names(): string[] {
    return [...this.handlers.keys()];
  }

  async run(text: string, call: Call): Promise<boolean> {
    const [name, argument] = splitFirstWord(text.trim());
    const say: Say =
      call.say ?? ((answer: string): Promise<void> => this.notify(call.chat, answer));
    try {
      return await this.dispatch(name, argument.trim(), { ...call, say });
    } catch (error) {
      if (isAbort(error)) throw error;
      await say(`${name} failed: ${errorText(error)}`);
      return false;
    }
  }

  private async dispatch(
    name: string,
    argument: string,
    call: Call & { readonly say: Say },
  ): Promise<boolean> {
    const source = chatSource(call.chat, this.apps.keys());
    const origin = call.via === "app" && source !== null ? this.apps.get(source) : undefined;
    const handler = this.handlers.get(name);
    if (call.via === "mobile" && !MOBILE_COMMANDS.includes(name)) {
      await call.say(`${name}: ${TYPE_IN_WEB_UI} (command not allowed from mobile)`);
    } else if (origin && appBarred(name, this.apps.keys())) {
      await call.say(`${name}: ${TYPE_IN_WEB_UI} (keys stay off ${origin.label})`);
    } else if (ADMIN_COMMANDS.includes(name) && !call.admin) {
      await call.say(`${name} is for this server's admin`);
    } else if (handler) {
      return handler(argument, call);
    } else {
      await call.say(HELP);
    }
    return false;
  }
}
