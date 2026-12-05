/** /subagent: the subagents of the chat's developer, and stopping, steering or reviving one. */
import type { Handle } from "../../std/aio.ts";
import type { Answer, Subagents } from "../subagents.ts";
import { type Part, partition } from "./part.ts";

const USAGE = "usage: /subagent stop <id> | steer <id> <text> | revive <id> <text>";

/** Waits for the turn a command started, stopping it with `signal` (see `watch` of `project.ts`). */
export type Wait = (turn: Handle<void>, signal?: AbortSignal) => Promise<void>;

/**
 * No arguments: the chat's subagents with their ids. `stop`, `steer` and `revive` name one by
 * its id; the last two carry the words for it.
 */
export function subagentCommands(subagents: Subagents, wait: Wait): Part {
  return {
    "/subagent": async (arg, { chat, kit, signal, say }) => {
      if (arg === "") {
        const rows = subagents.list(chat);
        return say(
          rows.length > 0 ? `${rows.join("\n")}\n${USAGE}` : `no subagents in this chat\n${USAGE}`,
        );
      }
      const [verb, rest] = partition(arg);
      const [id, said] = partition(rest.trim());
      const text = said.trim();
      if (id === "" || (verb !== "stop" && text === "")) return say(USAGE);
      let answer: Answer;
      if (verb === "stop") answer = await subagents.stop(chat, id);
      else if (verb === "steer") answer = subagents.steer(chat, id, text, kit);
      else if (verb === "revive") answer = subagents.revive(chat, id, text, kit);
      else return say(USAGE);
      await say(answer.note);
      if (answer.turn !== undefined) await wait(answer.turn, signal);
    },
  };
}
