/** `/autoresearch`: the optimise loop over the chat's repo. Not on a company server, whose repo is not on its disk. */
import { type AutoResearch, AutoResearchError, parseSpec, USAGE } from "../../chat/autoresearch.ts";
import { ASK_ONLY } from "../../chat/seats.ts";
import { type Part, unavailableCommands } from "./part.ts";

export function autoresearchCommands(research: AutoResearch | null): Part {
  if (research === null) return unavailableCommands(["/autoresearch"]);
  return {
    "/autoresearch": async (arg, { chat, kit, say }) => {
      if (arg === "") return say(USAGE);
      if (arg === "status") return say(research.status());
      if (arg === "stop") return say(research.stop() ? "stopping" : "no run is going");
      if (kit?.readonly) return say(ASK_ONLY);
      try {
        if (arg === "discard") return say(await research.discard());
        const spec = parseSpec(arg);
        if (typeof spec === "string") return say(spec);
        const run = await research.start(chat, spec);
        await say(
          `${run.branch} started from the committed HEAD in ${run.dir}: the baseline first, then up to ${spec.max} tries. /autoresearch stop ends it`,
        );
      } catch (e) {
        if (e instanceof AutoResearchError) return say(e.message);
        throw e;
      }
    },
  };
}
