import { ForkRefused } from "../../chat/context.ts";
import type { UiLog } from "../../core/uilog.ts";
import type { ForkBody } from "../../core/wire.ts";
import { type CommandCall, type Part, refuse, reply } from "./part.ts";

const FORK_USAGE: string =
  "/fork [<n>]: fork this chat from your n-th message back (the last, by default)";
const MAX_CLIPPED_LENGTH: number = 60;

export type ForkChat = (chat: string, row: number) => Promise<ForkBody>;

export type Aside = (chat: string, question: string, signal?: AbortSignal) => Promise<void>;

function clip(text: string): string {
  const line = text.split("\n")[0] ?? "";
  return line.length > MAX_CLIPPED_LENGTH ? `${line.slice(0, MAX_CLIPPED_LENGTH - 1)}…` : line;
}

async function runFork(
  log: Pick<UiLog, "load">,
  fork: ForkChat,
  argument: string,
  { chat, say }: CommandCall,
): Promise<boolean> {
  const back = argument === "" ? 1 : Number(argument);
  if (!Number.isInteger(back) || back < 1) return refuse(say, FORK_USAGE);
  const picked = log
    .load(chat)
    .filter((message) => message.type === "human")
    .at(-back);
  if (picked?.id === undefined) return refuse(say, `there is no message ${back} back in this chat`);
  try {
    const forked = await fork(chat, picked.id);
    return await reply(
      say,
      `forked into ${forked.channel}: the conversation as it was before "${clip(forked.text)}"`,
    );
  } catch (error) {
    if (error instanceof ForkRefused) return refuse(say, error.message);
    throw error;
  }
}

export function forkCommands(log: Pick<UiLog, "load">, fork: ForkChat, aside: Aside): Part {
  return {
    "/fork": (argument: string, call: CommandCall): Promise<boolean> =>
      runFork(log, fork, argument, call),
    "/btw": async (argument: string, { chat, signal }: CommandCall): Promise<boolean> => {
      await aside(chat, argument, signal);
      return true;
    },
  };
}
