/** /steer /stats /learn: what keeps going wrong, the scorecard, and what a chat taught. */
import type { Toolkit } from "../../domain.ts";
import { FILE } from "../../flow.ts";
import { ASK_ONLY } from "../../lobby.ts";
import type { Graph } from "../../memory.ts";
import type { Orchestrator } from "../../orchestrator/service.ts";
import * as stats from "../../stats.ts";
import { USAGE as STEER_USAGE, type Steer } from "../../steer.ts";
import { type Asked, type Part, words } from "./part.ts";

/**
 * Has the chat's developer do `text` with `kit`'s tools. With a `signal` the call waits for
 * its turn (the editor's response stays open for it) and stops it with the signal; without,
 * the turn runs on after the command returns.
 */
export type Develop = (
  chat: string,
  text: string,
  kit: Toolkit | null,
  signal?: AbortSignal,
) => Promise<void>;

/** What `/learn` asks of the chat's developer, which has the conversation in its session. */
const LEARN =
  "Turn what this conversation taught you about working in this repo into a skill, so the" +
  " next agent does not have to be told again{topic}. A skill is the file" +
  " `.claude/skills/<short-kebab-name>/SKILL.md`: YAML frontmatter with `name` and" +
  " `description` (one sentence saying when to use it), then the procedure as short steps" +
  " with the exact commands and paths. Only what was shown or confirmed in this" +
  " conversation, no general advice; if nothing here is worth keeping, say so and stop." +
  " First reply with the path and the whole file and ask me to confirm. Save it only" +
  " after I say yes: with your `save_skill` tool when you have one (your file tools are" +
  " refused under `.claude/`), else with your file tools. If a skill for this already" +
  " exists, show the change instead.";

export function steerCommands(
  orch: Orchestrator,
  steer: Steer,
  memory: Graph | null,
  develop: Develop,
): Part {
  /**
   * `/steer`: the report; `/steer apply <n>` has the developer put one proposal into the
   * repo (the memory notes it first).
   */
  const steering = async (arg: string, { chat, kit, signal, say }: Asked): Promise<void> => {
    const [sub, ...n] = words(arg);
    if (!arg) return say(await steer.report());
    if (sub !== "apply") return say(STEER_USAGE);
    if (kit?.readonly) return say(ASK_ONLY);
    if (n.length !== 1) return say(STEER_USAGE);
    const p = steer.proposal(n[0]);
    if (memory) {
      const file = p.kind === "rule" ? "CLAUDE.md" : FILE;
      memory.harness.steered(p.kind, p.problem, p.proposal, file);
    }
    await develop(chat, steer.request(n[0]), kit, signal);
  };
  return {
    "/steer": steering,
    "/stats": async (_arg, { say }) => say(stats.report(orch)),
    "/learn": async (arg, { chat, kit, signal }) => {
      const topic = arg !== "" ? `: ${arg}` : "";
      await develop(
        chat,
        LEARN.replace("{topic}", () => topic),
        kit,
        signal,
      );
    },
  };
}
