import type { TaskHandle } from "../../std/aio.ts";
import type { Answer, Subagents } from "../subagents.ts";
import { type CommandCall, type Part, refuse, reply, splitFirstWord } from "./part.ts";

const USAGE: string = "usage: /subagent stop <id> | steer <id> <text> | revive <id> <text>";

export type Wait = (turn: TaskHandle<void>, signal?: AbortSignal) => Promise<void>;

interface SubagentOrder {
  readonly chat: string;
  readonly id: string;
  readonly text: string;
  readonly kit: CommandCall["kit"];
}

type SubagentAct = (subagents: Subagents, order: SubagentOrder) => Answer | Promise<Answer>;

const SUBAGENT_ACTS: Readonly<Record<string, SubagentAct>> = {
  stop: (subagents: Subagents, { chat, id }: SubagentOrder): Promise<Answer> =>
    subagents.stop(chat, id),
  steer: (subagents: Subagents, { chat, id, text, kit }: SubagentOrder): Answer =>
    subagents.steer(chat, id, text, kit),
  revive: (subagents: Subagents, { chat, id, text, kit }: SubagentOrder): Answer =>
    subagents.revive(chat, id, text, kit),
};

function listSubagents(subagents: Subagents, { chat, say }: CommandCall): Promise<boolean> {
  const rows = subagents.list(chat);
  return reply(
    say,
    rows.length > 0 ? `${rows.join("\n")}\n${USAGE}` : `no subagents in this chat\n${USAGE}`,
  );
}

async function runSubagentCommand(
  subagents: Subagents,
  wait: Wait,
  argument: string,
  call: CommandCall,
): Promise<boolean> {
  if (argument === "") return listSubagents(subagents, call);
  const { chat, kit, signal, say } = call;
  const [verb, rest] = splitFirstWord(argument);
  const [id, said] = splitFirstWord(rest.trim());
  const text = said.trim();
  if (id === "" || (verb !== "stop" && text === "") || !Object.hasOwn(SUBAGENT_ACTS, verb))
    return refuse(say, USAGE);
  const answer = await SUBAGENT_ACTS[verb](subagents, { chat, id, text, kit });
  await say(answer.note);
  if (answer.turn !== undefined) await wait(answer.turn, signal);
  return answer.ok;
}

export function subagentCommands(subagents: Subagents, wait: Wait): Part {
  return {
    "/subagent": (argument: string, call: CommandCall): Promise<boolean> =>
      runSubagentCommand(subagents, wait, argument, call),
  };
}
