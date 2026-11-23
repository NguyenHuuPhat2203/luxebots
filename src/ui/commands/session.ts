/** /clear /new /compact /steer: the lobby chat's context window, and the turn that runs in it. */
import type { Context } from "../../context.ts";
import type { Toolkit } from "../../domain.ts";
import type { Part } from "./part.ts";

const STEER_USAGE =
  "/steer <text>: tell the running turn what to do differently, or start a turn with it";

/**
 * `reset(channel)` drops a channel's transcript from the screen; `steer` puts words to the
 * chat's developer: into its running turn, else a turn of their own (with the editor's `kit`).
 */
export function contextCommands(
  context: Context,
  reset: (channel: string) => void,
  steer: (chat: string, text: string, kit: Toolkit | null) => void,
): Part {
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
    "/steer": async (arg, { chat, kit, say }) => {
      if (arg === "") return say(STEER_USAGE);
      steer(chat, arg, kit);
    },
  };
}
