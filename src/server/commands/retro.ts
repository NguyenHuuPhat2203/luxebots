import type { Changes } from "../../chat/changes.ts";
import { ASK_ONLY } from "../../chat/seats.ts";
import type { Toolkit } from "../../core/domain.ts";
import { CHECKS_FILE } from "../../core/flow.ts";
import type { Memory } from "../../memory/index.ts";
import type { Orchestrator } from "../../orchestrator/orchestrator.ts";
import { noSuchProposal, USAGE as RETRO_USAGE, type Retro } from "../../reports/retro.ts";
import * as stats from "../../reports/stats.ts";
import { type CommandCall, type Part, refuse, reply, splitWords } from "./part.ts";

export type Develop = (
  chat: string,
  text: string,
  kit: Toolkit | null,
  signal?: AbortSignal,
) => Promise<void>;

interface RetroDependencies {
  readonly retro: Retro;
  readonly memory: Memory | null;
  readonly develop: Develop;
}

const MAX_ENFORCED_NOTE_LENGTH: number = 200;

const LEARN_PROMPT: string =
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

function noteProposal({ retro, memory }: RetroDependencies, number: number): void {
  const proposal = retro.proposal(number);
  if (!memory) return;
  const file = proposal.kind === "rule" ? "CLAUDE.md" : CHECKS_FILE;
  const author = memory.harness.recordRetroChoice(
    proposal.kind,
    proposal.problem,
    proposal.proposal,
    file,
  );
  const decisions = retro.decisions(number);
  if (proposal.kind === "check" && decisions.length > 0) {
    const note = `enforced by check: ${proposal.proposal}`.slice(0, MAX_ENFORCED_NOTE_LENGTH);
    memory.harness.enforced(decisions, note, author);
  }
}

async function runRetro(
  dependencies: RetroDependencies,
  argument: string,
  { chat, kit, signal, say }: CommandCall,
): Promise<boolean> {
  const { retro, develop } = dependencies;
  const [verb, ...numbers] = splitWords(argument);
  if (!argument) return reply(say, await retro.report());
  if (verb !== "apply") return refuse(say, RETRO_USAGE);
  if (kit?.lendsNoWriters) return refuse(say, ASK_ONLY);
  if (numbers.length !== 1) return refuse(say, RETRO_USAGE);
  const [typed] = numbers;
  if (!/^[0-9]+$/.test(typed)) throw noSuchProposal(typed);
  const number = Number(typed);
  noteProposal(dependencies, number);
  await develop(chat, retro.request(number), kit, signal);
  return true;
}

export function retroCommands(
  orch: Orchestrator,
  retro: Retro,
  changes: Changes,
  memory: Memory | null,
  develop: Develop,
): Part {
  return {
    "/retro": (argument: string, call: CommandCall): Promise<boolean> =>
      runRetro({ retro, memory, develop }, argument, call),
    "/stats": async (_argument: string, { say }: CommandCall): Promise<boolean> =>
      reply(say, stats.scorecardText(orch, changes)),
    "/learn": async (argument: string, { chat, kit, signal }: CommandCall): Promise<boolean> => {
      const topic = argument !== "" ? `: ${argument}` : "";
      await develop(
        chat,
        LEARN_PROMPT.replace("{topic}", () => topic),
        kit,
        signal,
      );
      return true;
    },
  };
}
