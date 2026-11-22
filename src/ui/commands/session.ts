/** /clear /new /compact: the lobby chat's context window. */
import type { Context } from "../../context.ts";
import type { Part } from "./part.ts";

/** `reset(channel)` drops a channel's transcript from the screen. */
export function contextCommands(context: Context, reset: (channel: string) => void): Part {
  return {
    "/clear": async (_arg, { chat, say }) => {
      const roles = context.clear(chat);
      reset(chat);
      await say(`chat cleared: history + context (${roles.join(", ") || "none"})`);
    },
    "/new": async (_arg, { chat, say }) => {
      const roles = context.new(chat);
      await say(`fresh session for ${roles.join(", ") || "nobody (none open)"}`);
    },
    "/compact": async (_arg, { chat, say }) => {
      const roles = context.compact(chat);
      await say(roles.length > 0 ? `compacting ${roles.join(", ")}…` : "no open session");
    },
  };
}
