import type { Context } from "../../chat/context.ts";
import type { Toolkit } from "../../core/domain.ts";
import { type CommandCall, type Part, refuse, reply } from "./part.ts";

const STEER_USAGE: string =
  "/steer <text>: tell the running turn what to do differently, or start a turn with it";

export type SteerChat = (
  chat: string,
  text: string,
  kit: Toolkit | null,
  signal?: AbortSignal,
) => Promise<void>;

export function contextCommands(
  context: Context,
  reset: (channel: string) => void,
  steer: SteerChat,
): Part {
  return {
    "/clear": async (_argument: string, { chat, say }: CommandCall): Promise<boolean> => {
      const roles = context.clear(chat);
      reset(chat);
      return reply(say, `chat cleared: history + context (${roles.join(", ") || "none"})`);
    },
    "/new": async (_argument: string, { chat, say }: CommandCall): Promise<boolean> => {
      const roles = context.new(chat);
      return reply(say, `fresh session for ${roles.join(", ") || "nobody (none open)"}`);
    },
    "/compact": async (_argument: string, { chat, say }: CommandCall): Promise<boolean> => {
      const roles = context.compact(chat);
      return roles.length > 0
        ? reply(say, `compacting ${roles.join(", ")}…`)
        : refuse(say, "no open session");
    },
    "/steer": async (
      argument: string,
      { chat, kit, signal, say }: CommandCall,
    ): Promise<boolean> => {
      if (argument === "") return refuse(say, STEER_USAGE);
      await steer(chat, argument, kit, signal);
      return true;
    },
  };
}
