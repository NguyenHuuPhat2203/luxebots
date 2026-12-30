import {
  type AppCommand,
  type CommandCall,
  type CommandHandler,
  type Part,
  refuse,
  reply,
  unavailableCommands,
} from "./part.ts";
import { APP_ARGS, COMMANDS } from "./table.ts";

const BRIDGE_COMMANDS: readonly string[] = ["/repo", "/stop"];

export function appChatCommands(): Part {
  return Object.fromEntries(
    BRIDGE_COMMANDS.map((name): [string, CommandHandler] => [
      name,
      (_argument: string, { say }: CommandCall): Promise<boolean> =>
        refuse(say, `${name} works in a chat with a chat app's bot (Telegram, Discord, Slack)`),
    ]),
  );
}

export function appCommands(apps: ReadonlyMap<string, AppCommand>): Part {
  const absent = COMMANDS.filter(([name, args]) => args === APP_ARGS && !apps.has(name.slice(1)));
  return {
    ...unavailableCommands(absent.map(([name]) => name)),
    ...Object.fromEntries(
      [...apps].map(([name, app]): [string, CommandHandler] => [
        `/${name}`,
        async (argument: string, { say }: CommandCall): Promise<boolean> =>
          reply(say, await app.command(argument)),
      ]),
    ),
  };
}
