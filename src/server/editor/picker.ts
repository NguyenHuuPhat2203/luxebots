/**
 * Slips and VS Code's question picker: how a slip is put to it as the arguments of a
 * `vscode_askQuestions` call, and how what it returns reads back (what was picked, the
 * human's answers to the spec's open questions). The endpoint decides the slip.
 */
import type { SlipKind, SlipMessage, SpecData } from "../../core/wire.ts";
import { labelOf, type Verb, verbs } from "../lines.ts";

export const ASK_TOOL = "vscode_askQuestions"; // VS Code's own question picker, offered in Agent mode

/** One question of VS Code's question picker. */
interface PickerQuestion {
  header: string;
  question: string;
  options?: { label: string; recommended?: boolean }[];
  allowFreeformInput?: boolean;
}

/** The arguments of a `vscode_askQuestions` call. */
interface PickerArgs {
  questions: PickerQuestion[];
}

/** What the picker returns for one question: the options picked and the free text typed. */
interface PickerAnswer {
  selected?: unknown;
  freeText?: unknown;
}

/** The picker's answers by question header. */
type PickerAnswers = Record<string, PickerAnswer | undefined>;

/** The spec a spec gate slip carries; one the slip lacks reads as a spec with no questions. */
function specOf(ask: SlipMessage): SpecData {
  return (ask.data ?? {}) as SpecData; // the one cast: `data` is the spec as `ask` was given it
}

/** What differs by kind in the picker's wording: the header that names the slip, its question, and the one that asks what a Reject should change. */
const WORDS: Record<
  SlipKind,
  {
    header: (ask: SlipMessage) => string;
    question: (ask: SlipMessage) => string;
    rejecting: (ask: SlipMessage) => string;
  }
> = {
  gate: {
    header: (ask) => `${ask.channel} · ${ask.gate}${ask.taskId ? `:${ask.taskId}` : ""}`,
    question: (ask) => {
      const task = ask.taskId ? ` of task ${ask.taskId}` : "";
      return `Approve the ${ask.gate}${task} of feature ${ask.channel}?`;
    },
    rejecting: (ask) => {
      const task = ask.taskId ? ` of task ${ask.taskId}` : "";
      return `Reject the ${ask.gate}${task} of feature ${ask.channel}: what should change?`;
    },
  },
  change: {
    header: (ask) => ask.key,
    question: (ask) => `Approve ${ask.text.split("\n")[0]}?`,
    rejecting: () => "Reject the change: what should change?",
  },
  tool: {
    header: (ask) => ask.key,
    question: (ask) => ask.text.split("\n").join(" "),
    rejecting: () => "Reject the change: what should change?",
  },
};

/**
 * What the picker calls a slip's question. The answer is read back by it, so it names the
 * one slip (a feature's gate: `<feature> · <gate>[:<task>]`; a chat's change or tool call:
 * its key), never the gate alone: two slips of one feature or chat do not share one.
 */
const headerOf = (ask: SlipMessage): string => WORDS[ask.kind].header(ask);

/** The header of the picker that asks what a Reject should change. */
function whyHeader(ask: SlipMessage): string {
  return `${headerOf(ask)} · what to change`;
}

/** The answer a picked option of the slip's question gives; null when it names none. */
export function pickedVerb(ask: SlipMessage, choice: string | null): Verb | null {
  return verbs(ask).find((v) => labelOf(v, ask) === choice) ?? null;
}

/**
 * A slip as the arguments of VS Code's question picker: for a gate, the spec's open questions
 * first (the recommended option marked, free text allowed); then its options (`verbs`: Approve
 * or Reject; a tool call's Approve, Approve <tool> for this chat or Deny), by click or arrows +
 * Enter. Only a picked option decides: free text is what the picker's auto-reply/Autopilot
 * answers with. A picked Reject comes back as one more picker (`rejecting`): what should change.
 */
export function slipQuestion(ask: SlipMessage): PickerArgs {
  const fid = ask.channel;
  if (ask.rejecting) {
    const what = WORDS[ask.kind].rejecting(ask);
    return { questions: [{ header: whyHeader(ask), question: what.slice(0, 200) }] };
  }
  const open = ask.gate === "spec" ? (specOf(ask).questions ?? []) : [];
  return {
    questions: [
      ...open.map((q, i) => ({
        header: `${fid} · Q${i + 1}`,
        question: q.question.slice(0, 200),
        options: q.options.map((o, j) =>
          j === q.recommended ? { label: o, recommended: true } : { label: o },
        ),
        allowFreeformInput: true,
      })),
      {
        header: headerOf(ask),
        question: WORDS[ask.kind].question(ask).slice(0, 200),
        options: verbs(ask).map((v) => ({ label: labelOf(v, ask) })),
        allowFreeformInput: false,
      },
    ],
  };
}

/** What the picker came back with for a slip's own question. */
export interface Picked {
  /** the one option picked; null when none or several were */
  readonly choice: string | null;
  /** the free text typed with it, trimmed */
  readonly why: string;
  /** every question's answer: what `answered` reads */
  readonly answers: PickerAnswers;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/**
 * Reads the `answer` of a `vscode_askQuestions` call for the question `ask` put (its gate's,
 * or the rejection's `what to change`); null when the reply is not that: skipped, malformed,
 * or an auto-reply with no `selected` and `freeText`.
 */
export function asPicked(answer: string, ask: SlipMessage): Picked | null {
  let reply: unknown;
  try {
    reply = JSON.parse(answer);
  } catch {
    return null;
  }
  const given = isObject(reply) ? reply.answers : undefined;
  if (!isObject(given)) return null;
  const answers = given as PickerAnswers; // each entry is checked where it is read
  const header = ask.rejecting ? whyHeader(ask) : headerOf(ask);
  const got = answers[header];
  if (!isObject(got) || !("selected" in got) || !("freeText" in got)) return null;
  if (got.freeText && typeof got.freeText !== "string") return null;
  const picks = Array.isArray(got.selected) ? got.selected : [];
  return {
    choice: picks.length === 1 && typeof picks[0] === "string" ? picks[0] : null,
    why: typeof got.freeText === "string" ? got.freeText.trim() : "",
    answers,
  };
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * The spec with the human's picks on its open questions (`answer`); null when the
 * picker left them all alone (the spec's recommended answers stand).
 */
export function answered(ask: SlipMessage, picked: Picked): SpecData | null {
  const spec = specOf(ask);
  let hit = false;
  const questions = (spec.questions ?? []).map((q, i) => {
    const a: PickerAnswer = picked.answers[`${ask.channel} · Q${i + 1}`] ?? {};
    const got = text(Array.isArray(a.selected) ? a.selected[0] : "") || text(a.freeText);
    hit = hit || got !== "";
    return got ? { ...q, answer: got } : q;
  });
  return hit ? { ...spec, questions } : null;
}
