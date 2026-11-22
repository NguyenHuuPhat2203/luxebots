/** /inbox and /routine: what runs unasked. Null on a company server. */
import type { Inbox } from "../../inbox.ts";
import type { Routines } from "../../routines.ts";
import { chatSource } from "../../uilog.ts";
import { type Call, type Part, unavailableCommands, words } from "./part.ts";

/**
 * The inbox says what happened; where to fetch depends on where the human typed: the web UI
 * has a button, VS Code and the chat apps only the command. Only the commands that chose a
 * mailbox get it: `mock`, and `login` into Microsoft.
 */
function hint(inbox: Inbox, apps: readonly string[], arg: string, call: Call, reply: string) {
  const [head, ...rest] = words(arg);
  const chose =
    rest.length === 0 &&
    (head === "mock" || (head === "login" && inbox.status().source === "graph"));
  if (!chose) return reply;
  const button = call.via === "web" && chatSource(call.chat, apps) === "web";
  return `${reply} ${button ? "Fetch now in Settings › Connections." : "Fetch now with /inbox."}`;
}

/** `apps`: the names of the chat apps, which tell a chat app's chat from the web's. */
export function inboxCommands(inbox: Inbox | null, apps: readonly string[]): Part {
  if (inbox === null) return unavailableCommands(["/inbox"]);
  return {
    "/inbox": async (arg, call) => call.say(hint(inbox, apps, arg, call, await inbox.command(arg))),
  };
}

export function routineCommands(routines: Routines | null): Part {
  if (routines === null) return unavailableCommands(["/routine"]);
  return { "/routine": async (arg, { say }) => say(await routines.command(arg)) };
}
