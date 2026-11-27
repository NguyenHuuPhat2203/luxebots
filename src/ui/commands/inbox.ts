/** /inbox and /routine: what runs unasked. Null on a company server. */

import { chatSource } from "../../core/uilog.ts";
import type { Inbox } from "../../mail/inbox.ts";
import type { Routines } from "../../reports/routines.ts";
import { type Call, type Part, unavailableCommands, words } from "./part.ts";

/**
 * The inbox says what happened; where to fetch depends on where the human typed: the web UI
 * has a button, VS Code and the chat apps only the command. Only what left a mailbox ready to
 * fetch gets it: `mock`, and a `login` that signed in.
 */
function hint(apps: readonly string[], arg: string, call: Call, reply: string) {
  const [head, ...rest] = words(arg);
  const chose =
    (head === "mock" && rest.length === 0) ||
    (head === "login" && reply.startsWith("inbox: signed in"));
  if (!chose) return reply;
  const button = call.via === "web" && chatSource(call.chat, apps) === "web";
  return `${reply} ${button ? "Fetch now in Settings › Connections." : "Fetch now with /inbox."}`;
}

/** `apps`: the names of the chat apps, which tell a chat app's chat from the web's. */
export function inboxCommands(inbox: Inbox | null, apps: readonly string[]): Part {
  if (inbox === null) return unavailableCommands(["/inbox"]);
  return {
    "/inbox": async (arg, call) => call.say(hint(apps, arg, call, await inbox.command(arg))),
  };
}

export function routineCommands(routines: Routines | null): Part {
  if (routines === null) return unavailableCommands(["/routine"]);
  return { "/routine": async (arg, { say }) => say(await routines.command(arg)) };
}
