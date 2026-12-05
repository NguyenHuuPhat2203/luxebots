/** /fork /btw: a chat forked from an earlier message of its human, and a question asked on the side. */
import { ForkRefused } from "../../chat/context.ts";
import type { UiLog } from "../../core/uilog.ts";
import type { ForkBody } from "../../core/wire.ts";
import type { Part } from "./part.ts";

const FORK_USAGE = "/fork [<n>]: fork this chat from your n-th message back (the last, by default)";

/** A new chat forked at the message of a chat's log row (`fork` of `ui/project.ts`). */
export type ForkFn = (chat: string, row: number) => Promise<ForkBody>;

/**
 * Asks the question on the side in `chat` (`Lobby.aside`). With a `signal` it waits for the answer (the
 * editor's response stays open for it) and stops the run with the signal.
 */
export type Aside = (chat: string, question: string, signal?: AbortSignal) => Promise<void>;

export function forkCommands(log: Pick<UiLog, "load">, fork: ForkFn, aside: Aside): Part {
  return {
    "/fork": async (arg, { chat, say }) => {
      const back = arg === "" ? 1 : Number(arg);
      if (!Number.isInteger(back) || back < 1) return say(FORK_USAGE);
      const picked = log
        .load(chat)
        .filter((m) => m.type === "human")
        .at(-back);
      if (picked?.id === undefined) return say(`there is no message ${back} back in this chat`);
      try {
        const forked = await fork(chat, picked.id);
        await say(
          `forked into ${forked.channel}: the conversation as it was before "${clip(forked.text)}"`,
        );
      } catch (e) {
        if (e instanceof ForkRefused) return say(e.message);
        throw e;
      }
    },
    "/btw": async (arg, { chat, signal }) => {
      await aside(chat, arg, signal);
    },
  };
}

/** `text` cut to a line of 60 characters. */
function clip(text: string): string {
  const line = text.split("\n")[0] ?? "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}
