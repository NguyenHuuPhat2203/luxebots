/**
 * /login /status /logout: how each provider signs in: `anthropic` (Claude Code, the
 * harness's main brain), `openai` (the Codex CLI) and `google` (the Antigravity CLI), each with
 * its subscription or its API key, one at a time. A subscription is always the sign-in its CLI
 * keeps itself, which luxebots never reads (Claude Code's is one apart, in the home): for
 * OpenAI and Google their key, when one is kept in the home's `Secrets`, wins over it.
 */
import { GOOGLE_KEY } from "../../brains/antigravity.ts";
import type { ClaudeAuth } from "../../brains/auth.ts";
import { OPENAI_KEY } from "../../brains/codex.ts";
import { describe } from "../../core/domain.ts";
import { VERSION } from "../../core/release.ts";
import type { Secrets } from "../../core/secrets.ts";
import { type Part, partition, type Say } from "./part.ts";

/** The providers whose subscription is the sign-in of their own CLI, and their key's name. */
const CLI_SIGN_IN: Readonly<Record<string, { cli: string; key: string }>> = {
  openai: { cli: "codex", key: OPENAI_KEY },
  google: { cli: "agy", key: GOOGLE_KEY },
};

const USAGE =
  "usage: /login anthropic|openai|google subscription | api-key <key> (one at a time per provider)";

/** Never echoes `arg`: for `api-key` it holds the key. Commands are not logged. */
async function login(
  auth: ClaudeAuth,
  secrets: Secrets | null,
  arg: string,
  say: Say,
  fetchFn: typeof fetch | undefined,
): Promise<void> {
  const [provider, rest] = partition(arg.trim());
  const [method, key] = partition(rest.trim());
  if (provider === "anthropic") {
    if (method === "api-key") {
      await auth.setApiKey(key.trim());
      return say("anthropic: using your API key (billed per token); subscription signed out");
    }
    if (method !== "subscription") return say(USAGE);
    auth.dropApiKey();
    let s = await auth.status();
    if (!s.loggedIn) {
      // a company server's human is at another machine
      if (secrets === null || process.platform !== "win32") {
        const line = auth.signInLine();
        return say(
          `Sign in to Claude Code in a terminal on the machine luxebots runs on:\n${line}`,
        );
      }
      auth.cli.bin(); // none on this machine: the error says so, before a window is promised
      await say("Claude Code opened a window of its own: sign in there.");
      s = await auth.signIn();
    }
    return say(
      s.loggedIn
        ? `anthropic: using the subscription as ${s.email || "this account"}`
        : "anthropic: not signed in, the window was closed before the sign-in was done",
    );
  }
  const by = CLI_SIGN_IN[provider];
  if (by === undefined || !["api-key", "subscription"].includes(method)) return say(USAGE);
  if (secrets === null) return say(`${provider} is not available on this server`);
  if (method === "api-key") {
    await secrets.put(by.key, key.trim(), { fetchFn });
    return say(
      `${provider}: using your API key (billed per token); put a role that only reads on it with /settings <role> ${provider}[/<model>]`,
    );
  }
  secrets.drop(by.key);
  return say(
    `${provider}: using the subscription \`${by.cli}\` is signed in with (run \`${by.cli}\` once to sign in)`,
  );
}

async function logout(auth: ClaudeAuth, secrets: Secrets | null, arg: string): Promise<string> {
  const provider = arg.trim();
  if (provider === "anthropic") return `anthropic: ${await auth.logout()}`;
  const by = CLI_SIGN_IN[provider];
  if (by === undefined) return "usage: /logout anthropic|openai|google";
  if (secrets?.drop(by.key)) return `${provider}: API key dropped; the subscription is used`;
  return `${provider}: no API key was kept; the subscription is \`${by.cli}\`'s own: sign out there`;
}

/** The versions at work, then one line per provider: which sign-in is in use. */
async function status(auth: ClaudeAuth, secrets: Secrets | null): Promise<string> {
  const { version, path, problem } = await auth.cli.view();
  const lines = [
    `luxebots ${VERSION}, ${problem ?? `Claude Code ${version ?? "(version unknown)"} (${path})`}`,
    `anthropic: ${describe(await auth.status())}`,
  ];
  for (const [provider, by] of Object.entries(CLI_SIGN_IN)) {
    if (secrets === null) lines.push(`${provider}: not on this server`);
    else if (secrets.has(by.key)) lines.push(`${provider}: API key`);
    else lines.push(`${provider}: subscription (the sign-in of \`${by.cli}\`)`);
  }
  return lines.join("\n");
}

/** `secrets`: where the keys are kept; null: OpenAI and Google are not here (a company server). */
export function authCommands(
  auth: ClaudeAuth,
  secrets: Secrets | null = null,
  fetchFn?: typeof fetch,
): Part {
  return {
    "/login": (arg, { say }) => login(auth, secrets, arg, say, fetchFn),
    "/status": async (_arg, { say }) => say(await status(auth, secrets)),
    "/logout": async (arg, { say }) => say(await logout(auth, secrets, arg)),
  };
}
