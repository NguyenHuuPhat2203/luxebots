import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type HarnessTool, newHarnessTool, type ToolQuestion } from "../core/domain.ts";
import type { MetricDefinition, MetricRow } from "../core/wire.ts";
import { isFile, readJson, relativeTo, resolveReal, writeJson } from "../std/files.ts";
import { readMetric } from "../std/metric_line.ts";

export const ENDORSE_TOOL: string = "endorse_metric";

const MAX_NAME_CHARS: number = 80;
const MAX_MEANING_CHARS: number = 300;
const MAX_UNIT_CHARS: number = 20;
const MAX_FRACTION_DIGITS: number = 6;

const BRIEF_HEAD: string =
  "[luxebots] Endorsed metrics of this project. A number of one comes from running its script" +
  " and from no other calculation:";

interface StoredMetric extends MetricDefinition {
  readonly slug: string;
  readonly scriptHash: string;
  readonly endorsedBy: string;
  readonly endorsedAt: number;
}

interface Proposal extends MetricDefinition {
  readonly slug: string;
  readonly scriptHash: string;
}

export interface Endorsing {
  readonly tool: HarnessTool;
  readonly question: ToolQuestion;
}

export interface MetricsSetup {
  readonly file: string;
  readonly root: string;
  readonly owner: string;
  readonly now?: () => number;
}

function slugOf(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const oneLine = (value: unknown): string =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();

function shownValue(value: number, unit: string): string {
  const digits = value.toLocaleString("en-US", { maximumFractionDigits: MAX_FRACTION_DIGITS });
  if (unit === "") return digits;
  return unit === "%" ? `${digits}%` : `${digits} ${unit}`;
}

function scriptAt(root: string, asked: string): { script: string; scriptHash: string } | null {
  const file = path.resolve(root, asked);
  if (asked === "" || !isFile(file)) return null;
  const inside = relativeTo(resolveReal(root), resolveReal(file));
  if (inside === null) return null;
  const scriptHash = createHash("sha256").update(readFileSync(file)).digest("hex");
  return { script: inside.replaceAll("\\", "/"), scriptHash };
}

function proposalOf(root: string, input: Record<string, unknown>): Proposal | string {
  const name = oneLine(input.name);
  const means = oneLine(input.means);
  const unit = oneLine(input.unit);
  const slug = slugOf(name);
  if (slug === "" || name.length > MAX_NAME_CHARS) {
    return `error: a metric's name is 1 to ${MAX_NAME_CHARS} characters`;
  }
  if (means === "" || means.length > MAX_MEANING_CHARS) {
    return `error: say what it means in one sentence of at most ${MAX_MEANING_CHARS} characters`;
  }
  if (unit.length > MAX_UNIT_CHARS) return `error: a unit is at most ${MAX_UNIT_CHARS} characters`;
  const found = scriptAt(root, String(input.script ?? "").trim());
  if (found === null) return `error: no such script in the project: ${oneLine(input.script)}`;
  const read = readMetric(String(input.printed ?? ""), slug);
  if (read === null || !Number.isFinite(read.value)) {
    return `error: printed must be the line the script printed: METRIC ${slug}=<number>`;
  }
  return { slug, name, means, ...found, value: shownValue(read.value, unit) };
}

function questionText({ name, means, script, value }: MetricDefinition): string {
  return `Keep this definition?\n${name}: ${means}\nComputed by ${script}. On today's data: ${value}.`;
}

export class Metrics {
  private readonly file: string;
  private readonly root: string;
  private readonly owner: string;
  private readonly now: () => number;
  private readonly bySlug: Map<string, StoredMetric>;

  constructor({ file, root, owner, now = Date.now }: MetricsSetup) {
    this.file = file;
    this.root = root;
    this.owner = owner;
    this.now = now;
    this.bySlug = new Map(
      readJson<StoredMetric[]>(file, []).map((metric) => [metric.slug, metric]),
    );
  }

  list(): MetricRow[] {
    return [...this.bySlug.values()].map(({ scriptHash, ...metric }) => ({
      ...metric,
      changed: scriptAt(this.root, metric.script)?.scriptHash !== scriptHash,
    }));
  }

  drop(slug: string): boolean {
    if (!this.bySlug.delete(slug)) return false;
    this.save();
    return true;
  }

  brief(): string {
    const lines = this.list().map(({ slug, name, means, script, changed }) =>
      changed
        ? `- ${name} (metric=${slug}): ${script} changed since it was endorsed, so it is not` +
          ` endorsed now. Propose it again with ${ENDORSE_TOOL} before a conclusion uses it.`
        : `- ${name} (metric=${slug}): ${means} Script: ${script}`,
    );
    return lines.length === 0 ? "" : [BRIEF_HEAD, ...lines].join("\n");
  }

  endorsing(cwd: string): Endorsing {
    const asked = new WeakMap<Record<string, unknown>, Proposal>();
    const question: ToolQuestion = (input: Record<string, unknown>) => {
      const proposal = proposalOf(cwd, input);
      if (typeof proposal === "string") return { refused: proposal };
      asked.set(input, proposal);
      const { name, means, script, value } = proposal;
      const definition = { name, means, script, value };
      return { text: questionText(definition), definition };
    };
    const tool = newHarnessTool({
      name: ENDORSE_TOOL,
      description:
        "Propose a metric of this project for the human to endorse: its name, what it means and the" +
        " script that computes it. Run the script first, in this turn. The call waits for the human.",
      schema: {
        type: "object",
        properties: {
          name: { type: "string", description: 'what people call it, such as "Net revenue"' },
          means: { type: "string", description: "what it means, in one sentence" },
          script: { type: "string", description: "the script's path in the project" },
          printed: {
            type: "string",
            description:
              "the line the script printed: METRIC <slug>=<number>, the slug being the name in" +
              " lower case with _ for what is no letter or digit",
          },
          unit: { type: "string", description: 'the value\'s unit, such as "USD" or "%"' },
        },
        required: ["name", "means", "script", "printed"],
        additionalProperties: false,
      },
      keeps: true,
      handler: async (input: Record<string, unknown>): Promise<string> =>
        this.keep(cwd, asked.get(input)),
    });
    return { tool, question };
  }

  private keep(cwd: string, proposal: Proposal | undefined): string {
    if (proposal === undefined) throw new Error("no human was asked, so nothing is endorsed");
    if (scriptAt(cwd, proposal.script)?.scriptHash !== proposal.scriptHash) {
      throw new Error("the script changed while the human was asked: run it and propose it again");
    }
    this.bySlug.set(proposal.slug, {
      ...proposal,
      endorsedBy: this.owner,
      endorsedAt: Math.floor(this.now() / 1000),
    });
    this.save();
    return `kept: ${proposal.name} is an endorsed metric (metric=${proposal.slug})`;
  }

  private save(): void {
    writeJson(this.file, [...this.bySlug.values()]);
  }
}
