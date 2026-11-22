/** /<app>: each chat app's own command (token, allow, on, off...). None on a company server. */

import { type AppCommand, type Part, unavailableCommands } from "./part.ts";
import { APP_ARGS, COMMANDS } from "./table.ts";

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
