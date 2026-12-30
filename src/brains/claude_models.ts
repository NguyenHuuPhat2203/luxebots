import { tmpdir } from "node:os";
import {
  type ModelInfo,
  type SDKUserMessage,
  query as sdkQuery,
} from "@anthropic-ai/claude-agent-sdk";
import { ALIASES, EFFORTS } from "../core/domain.ts";
import type { ModelChoice, ModelsBody } from "../core/wire.ts";
import { withTimeout } from "../std/aio.ts";
import { unixNow } from "../std/dates.ts";
import { errorText } from "../std/errors.ts";
import type { ClaudeAuth } from "./auth.ts";
import { hostEnv } from "./claude_cli.ts";

const ASK_TIMEOUT_MS = 20_000;
const MODELS_TTL_S = 60 * 60;

const FALLBACK_CHOICES: readonly ModelChoice[] = ALIASES.map((alias) => ({
  id: alias,
  alias,
  name: alias[0].toUpperCase() + alias.slice(1),
  about: "",
  efforts: [...EFFORTS],
}));

async function askClaude(bin: string, env: Record<string, string>): Promise<ModelInfo[]> {
  const over: AbortController = new AbortController();
  async function* silentPrompt(): AsyncGenerator<SDKUserMessage> {
    await new Promise<void>((done) =>
      over.signal.addEventListener("abort", (): void => done(), { once: true }),
    );
  }
  const asked: ReturnType<typeof sdkQuery> = sdkQuery({
    prompt: silentPrompt(),
    options: {
      pathToClaudeCodeExecutable: bin,
      env: { ...hostEnv(), ...env },
      cwd: tmpdir(),
      settingSources: [],
      persistSession: false,
      abortController: over,
    },
  });
  try {
    return await withTimeout(asked.supportedModels(), ASK_TIMEOUT_MS);
  } finally {
    over.abort();
    asked.close();
  }
}

function choiceOf(model: ModelInfo): ModelChoice {
  const id: string = model.resolvedModel ?? model.value;
  const [first, ...rest] = model.description.split(" · ");
  const isVersionInDescription: boolean =
    !/\d/.test(model.displayName) && first.startsWith(`${model.displayName} `);
  return {
    id,
    alias: model.value === id ? "" : model.value,
    name: isVersionInDescription ? first : model.displayName,
    about: (isVersionInDescription ? rest : [first, ...rest]).join(", "),
    efforts: model.supportsEffort
      ? EFFORTS.filter((effort) => model.supportedEffortLevels?.includes(effort) ?? true)
      : [],
  };
}

export function choicesOf(models: readonly ModelInfo[]): ModelChoice[] {
  const choices: ModelChoice[] = models.filter((model) => model.value !== "default").map(choiceOf);
  return [
    ...choices.filter((choice) => choice.alias !== ""),
    ...choices.filter((choice) => choice.alias === ""),
  ];
}

type ModelsAuth = Pick<ClaudeAuth, "cli" | "runEnv" | "loggedIn">;

interface ClaudeModelsOptions {
  ask?: typeof askClaude;
  now?: () => number;
}

interface Asker {
  readonly version: string | null;
  readonly key: string;
}

interface KnownModels {
  readonly key: string;
  readonly askedAt: number;
  readonly body: Promise<ModelsBody>;
}

export class ClaudeModels {
  private readonly auth: ModelsAuth;
  private readonly ask: typeof askClaude;
  private readonly now: () => number;
  private last: KnownModels | null = null;

  constructor(auth: ModelsAuth, options: ClaudeModelsOptions = {}) {
    this.auth = auth;
    this.ask = options.ask ?? askClaude;
    this.now = options.now ?? unixNow;
  }

  async view(): Promise<ModelsBody> {
    const asker: Asker = await this.asker();
    const known: KnownModels | null = this.last;
    if (known?.key === asker.key && this.now() - known.askedAt < MODELS_TTL_S) return known.body;
    return await this.askFor(asker);
  }

  async refresh(): Promise<ModelsBody> {
    return await this.askFor(await this.asker());
  }

  private async asker(): Promise<Asker> {
    const version: string | null = await this.auth.cli.version();
    return { version, key: `${version}|${await this.auth.loggedIn()}` };
  }

  private async askFor({ version, key }: Asker): Promise<ModelsBody> {
    const askedAt: number = this.now();
    const body: Promise<ModelsBody> = this.read(version, askedAt);
    this.last = { key, askedAt, body };
    const answer: ModelsBody = await body;
    if (answer.why !== "" && this.last?.body === body) this.last = null;
    return answer;
  }

  private async read(version: string | null, askedAt: number): Promise<ModelsBody> {
    const fallback = (why: string): ModelsBody => ({
      models: [...FALLBACK_CHOICES],
      version,
      at: askedAt,
      why,
    });
    try {
      const problem: Awaited<ReturnType<ModelsAuth["cli"]["problem"]>> =
        await this.auth.cli.problem();
      if (problem !== null) return fallback(problem.text);
      const models: ModelChoice[] = choicesOf(
        await this.ask(this.auth.cli.programPath(), this.auth.runEnv()),
      );
      if (models.length === 0) return fallback("Claude Code named no models");
      return { models, version, at: askedAt, why: "" };
    } catch (error) {
      return fallback(`Claude Code did not say which models it has: ${errorText(error)}`);
    }
  }
}
