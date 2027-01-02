import type { Toolkit } from "../../core/domain.ts";

export type Say = (text: string) => Promise<void>;

export type Via = "web" | "editor" | "app" | "mobile";

export interface Call {
  readonly chat: string;
  readonly kit: Toolkit | null;
  readonly admin: boolean;
  readonly via: Via;
  readonly say?: Say;
  readonly signal?: AbortSignal;
  readonly origin?: string;
}

export type CommandCall = Call & { readonly say: Say };

export type CommandHandler = (argument: string, call: CommandCall) => Promise<boolean>;

export type Part = Readonly<Record<string, CommandHandler>>;

export interface AppCommand {
  readonly label: string;
  command(argument: string): Promise<string>;
}

export async function reply(say: Say, text: string): Promise<boolean> {
  await say(text);
  return true;
}

export async function refuse(say: Say, text: string): Promise<boolean> {
  await say(text);
  return false;
}

export function unavailableCommands(names: readonly string[]): Part {
  return Object.fromEntries(
    names.map((name): [string, CommandHandler] => [
      name,
      (_argument: string, { say }: CommandCall): Promise<boolean> =>
        refuse(say, `${name} is not available in this app`),
    ]),
  );
}

export function splitFirstWord(text: string): [string, string] {
  const space = text.indexOf(" ");
  return space < 0 ? [text, ""] : [text.slice(0, space), text.slice(space + 1)];
}

export function splitWords(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}
