import { type AutoResearch, AutoResearchError, parseGoal, USAGE } from "../../chat/autoresearch.ts";
import { ASK_ONLY } from "../../chat/seats.ts";
import { type CommandCall, type Part, refuse, reply, unavailableCommands } from "./part.ts";

async function startRun(
  research: AutoResearch,
  argument: string,
  { chat, say }: CommandCall,
): Promise<boolean> {
  const spec = parseGoal(argument);
  if (typeof spec === "string") return refuse(say, spec);
  const run = await research.start(chat, spec);
  return reply(
    say,
    `${run.branch} started from the committed HEAD in ${run.dir}: the baseline first, then up to ${spec.maxTries} tries. /autoresearch stop ends it`,
  );
}

async function runAutoresearch(
  research: AutoResearch,
  argument: string,
  call: CommandCall,
): Promise<boolean> {
  const { kit, say } = call;
  if (argument === "") return refuse(say, USAGE);
  if (argument === "status") return reply(say, research.status());
  if (argument === "stop") {
    return research.stop() ? reply(say, "stopping") : refuse(say, "no run is going");
  }
  if (kit?.lendsNoWriters) return refuse(say, ASK_ONLY);
  try {
    if (argument === "discard") return await reply(say, await research.discard());
    return await startRun(research, argument, call);
  } catch (error) {
    if (error instanceof AutoResearchError) return refuse(say, error.message);
    throw error;
  }
}

export function autoresearchCommands(research: AutoResearch | null): Part {
  if (research === null) return unavailableCommands(["/autoresearch"]);
  return {
    "/autoresearch": (argument: string, call: CommandCall): Promise<boolean> =>
      runAutoresearch(research, argument, call),
  };
}
