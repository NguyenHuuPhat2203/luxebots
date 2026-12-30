/** /retro /stats /learn: what keeps going wrong, the scorecard, and what a chat taught. */
import type { Changes } from "../../chat/changes.ts";
import { ASK_ONLY } from "../../chat/seats.ts";
import type { Toolkit } from "../../core/domain.ts";
import { CHECKS_FILE } from "../../core/flow.ts";
import type { Memory } from "../../memory/index.ts";
import type { Orchestrator } from "../../orchestrator/orchestrator.ts";
import { USAGE as RETRO_USAGE, type Retro } from "../../reports/retro.ts";
import * as stats from "../../reports/stats.ts";
import { type CommandCall, type Part, words } from "./part.ts";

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

export function retroCommands(
  orch: Orchestrator,
  retro: Retro,
  changes: Changes,
  memory: Memory | null,
  develop: Develop,
): Part {
  /**
   * `/retro`: the report; `/retro apply <n>` has the developer put one proposal into the
   * repo (the memory notes it first).
   */
  const retrospect = async (
    arg: string,
    { chat, kit, signal, say }: CommandCall,
  ): Promise<void> => {
    const [sub, ...n] = words(arg);
    if (!arg) return say(await retro.report());
    if (sub !== "apply") return say(RETRO_USAGE);
    if (kit?.readonly) return say(ASK_ONLY);
    if (n.length !== 1) return say(RETRO_USAGE);
    const p = retro.proposal(n[0]);
    if (memory) {
      const file = p.kind === "rule" ? "CLAUDE.md" : CHECKS_FILE;
      const by = memory.harness.steered(p.kind, p.problem, p.proposal, file);
      // a check stops the problem for good (a written rule did not, in the studies): the decisions it came from are retired
      const keys = retro.decisions(n[0]);
      if (p.kind === "check" && keys.length > 0) {
        memory.harness.enforced(keys, `enforced by check: ${p.proposal}`.slice(0, 200), by);
      }
    }
    await develop(chat, retro.request(n[0]), kit, signal);
  };
  return {
    "/retro": retrospect,
    "/stats": async (_arg, { say }) => say(stats.report(orch, changes)),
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
