/** /<app>: each chat app's own command (token, allow, on, off...). None on a company server. */

import { type AppCommand, type Part, unavailableCommands } from "./part.ts";
import { APP_ARGS, COMMANDS } from "./table.ts";

/** Where `/repo` and `/stop` work: the chat apps' bridges answer them before a line reaches `Commands`, so a line that does is typed elsewhere. */
export function appChatCommands(): Part {
  return Object.fromEntries(
    ["/repo", "/stop"].map((cmd) => [
      cmd,
      (_arg, { say }) =>
        say(`${cmd} works in a chat with a chat app's bot (Telegram, Discord, Slack)`),
    ]),
  );
}

export function appCommands(apps: ReadonlyMap<string, AppCommand>): Part {
  const absent = COMMANDS.filter(([name, args]) => args === APP_ARGS && !apps.has(name.slice(1)));
  return {
    ...unavailableCommands(absent.map(([name]) => name)),
    ...Object.fromEntries(
      [...apps].map(([name, app]) => [
        `/${name}`,
        async (arg, { say }) => say(await app.command(arg)),
      ]),
    ),
  };
}
