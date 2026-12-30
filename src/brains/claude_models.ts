/**
 * Which of Claude's models a human can pick, asked of the Claude Code on this machine: it knows what the account may use,
 * so a new model shows up here without a new luxebots. Asking starts one `claude` that is given no message: it costs
 * nothing, and is done again when Claude Code changes, someone signs in or out, or an hour has passed.
 */
import { tmpdir } from "node:os";
import {
  type ModelInfo,
  type SDKUserMessage,
  query as sdkQuery,
} from "@anthropic-ai/claude-agent-sdk";
import { ALIASES, EFFORTS } from "../core/domain.ts";
import type { ModelChoice, ModelsBody } from "../core/wire.ts";
import { withTimeout } from "../std/aio.ts";
import { errorText, unixNow } from "../std/compat.ts";
import type { ClaudeAuth } from "./auth.ts";

const ASK_MS = 20_000;
const MODELS_TTL_S = 60 * 60;

/** What the page offers until Claude Code answered: its own names of the newest models. */
const FALLBACK_CHOICES: readonly ModelChoice[] = ALIASES.map((a) => ({
  id: a,
  alias: a,
  name: a[0].toUpperCase() + a.slice(1),
  about: "",
  efforts: [...EFFORTS],
}));

/** Asks the `claude` at `bin` which models it offers. */
async function askClaude(bin: string, env: Record<string, string>): Promise<ModelInfo[]> {
  const over = new AbortController();
  // a prompt that never comes: Claude Code starts, says what it has, and is stopped
  async function* silent(): AsyncGenerator<SDKUserMessage> {
    await new Promise<void>((done) =>
      over.signal.addEventListener("abort", () => done(), { once: true }),
    );
  }
  const { CLAUDECODE: _nested, ...host } = process.env;
  const asked = sdkQuery({
    prompt: silent(),
    options: {
      pathToClaudeCodeExecutable: bin,
      env: { ...host, ...env },
      cwd: tmpdir(), // no project: nothing of one is read
      settingSources: [],
      persistSession: false,
      abortController: over,
    },
  });
  try {
    return await withTimeout(asked.supportedModels(), ASK_MS);
  } finally {
    over.abort();
    asked.close();
  }
}

/**
 * Claude Code's list as the page shows it: the newest of each name first, then the older versions (`alias` ""). Its own
 * "default" row is left out, since luxebots has a default of its own. Signed out it calls a model by its bare name and
 * puts the version before the description ("Opus 5.6 · For complex work · $4/$20 per Mtok").
 */
export function choicesOf(models: readonly ModelInfo[]): ModelChoice[] {
  const rows = models
    .filter((m) => m.value !== "default")
    .map((m): ModelChoice => {
      const id = m.resolvedModel ?? m.value;
      const [first, ...rest] = m.description.split(" · ");
      const versioned = !/\d/.test(m.displayName) && first.startsWith(`${m.displayName} `);
      return {
        id,
        alias: m.value === id ? "" : m.value,
        name: versioned ? first : m.displayName,
        about: (versioned ? rest : [first, ...rest]).join(", "),
        efforts: m.supportsEffort
          ? EFFORTS.filter((e) => m.supportedEffortLevels?.includes(e) ?? true)
          : [],
      };
    });
  return [...rows.filter((r) => r.alias !== ""), ...rows.filter((r) => r.alias === "")];
}

export class ClaudeModels {
  private readonly auth: Pick<ClaudeAuth, "cli" | "runEnv" | "loggedIn">;
  private readonly ask: typeof askClaude;
  private readonly now: () => number;
  private last: { of: string; at: number; body: Promise<ModelsBody> } | null = null;

  /** `ask` and `now` are a test's. */
  constructor(
    auth: Pick<ClaudeAuth, "cli" | "runEnv" | "loggedIn">,
    opts: { ask?: typeof askClaude; now?: () => number } = {},
  ) {
    this.auth = auth;
    this.ask = opts.ask ?? askClaude;
    this.now = opts.now ?? unixNow;
  }

  /** The models to pick from; `again`: asked now, whatever is known. It never fails: `why` says what kept Claude Code from answering. */
  async view(again = false): Promise<ModelsBody> {
    const version = await this.auth.cli.version();
    const of = `${version}|${await this.auth.loggedIn()}`;
    const known = this.last;
    if (!again && known?.of === of && this.now() - known.at < MODELS_TTL_S) return known.body;
    const at = this.now();
    const body = this.read(version, at);
    this.last = { of, at, body };
    const got = await body;
    if (got.why !== "" && this.last?.body === body) this.last = null; // it may answer the next time
    return got;
  }

  private async read(version: string | null, at: number): Promise<ModelsBody> {
    const without = (why: string): ModelsBody => ({
      models: [...FALLBACK_CHOICES],
      version,
      at,
      why,
    });
    try {
      const problem = await this.auth.cli.problem();
      if (problem !== null) return without(problem.text);
      const models = choicesOf(await this.ask(this.auth.cli.bin(), this.auth.runEnv()));
      if (models.length === 0) return without("Claude Code named no models");
      return { models, version, at, why: "" };
    } catch (e) {
      return without(`Claude Code did not say which models it has: ${errorText(e)}`);
    }
  }
}
