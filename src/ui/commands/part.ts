/** What a slash command is made of: the call it is run in, and a part (the commands of one area). */
import type { Toolkit } from "../../core/domain.ts";

export type Say = (text: string) => Promise<void>;

/** Where a command was typed: the web UI (the owner's), VS Code, a chat app's bridge, or a paired mobile device. */
export type Via = "web" | "editor" | "app" | "mobile";

/**
 * What differs from one call to the next, as `Commands.run` takes it. `chat` = the lobby chat
 * the command was typed in (/clear, /new, /compact act on it; /approve and /reject answer
 * its gates); `kit` = the editor's tools when it was typed in one; `admin`: may run the
 * `ADMIN` commands; `via`: where it was typed; `say`: answers somewhere other than the
 * chat; `signal`: stops a command that waits for the developer's turn (the editor's);
 * `origin`: where the web UI was reached (`http://127.0.0.1:8765`), for an answer that is a link.
 */
export interface Call {
  readonly chat: string;
  readonly kit: Toolkit | null;
  readonly admin: boolean;
  readonly via: Via;
  readonly say?: Say;
  readonly signal?: AbortSignal;
  readonly origin?: string;
}

/** A `Call` as a command sees it: where to answer is settled. */
export type Asked = Call & { readonly say: Say };

/**
 * What a command ends with: nothing, or `false` when it worded a refusal itself (a usage line),
 * so `Commands.run` answers false.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: a handler that ends by `return say(...)` returns void
type Ended = void | false;

/** The commands of one area by name (`"/login"`), each given its argument, trimmed. */
export type Part = Readonly<Record<string, (arg: string, call: Asked) => Promise<Ended>>>;

/** What `Commands` needs of a chat app: its `/<name>` and what a user reads of it. */
export interface AppCommand {
  readonly label: string;
  command(arg: string): Promise<string>;
}

/** A command whose part this app was built without: a company server has no inbox and no routines, and neither has the app a terminal chat builds for itself. */
const unavailable = (cmd: string): string => `${cmd} is not available in this app`;

/** `Part` of commands answered with `unavailable`. */
export function unavailableCommands(names: readonly string[]): Part {
  return Object.fromEntries(names.map((cmd) => [cmd, (_arg, { say }) => say(unavailable(cmd))]));
}

/** `str.partition(" ")`. */
export function partition(text: string): [string, string] {
  const i = text.indexOf(" ");
  return i < 0 ? [text, ""] : [text.slice(0, i), text.slice(i + 1)];
}

/** `str.split()`. */
export const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);
