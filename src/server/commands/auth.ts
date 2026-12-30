import { GOOGLE_KEY } from "../../brains/antigravity.ts";
import type { ClaudeAuth } from "../../brains/auth.ts";
import { OPENAI_KEY } from "../../brains/codex.ts";
import { describeForHumans } from "../../core/domain.ts";
import { VERSION } from "../../core/release.ts";
import type { Secrets } from "../../core/secrets.ts";
import { type CommandCall, type Part, refuse, reply, type Say, splitFirstWord } from "./part.ts";

interface CliSignIn {
  readonly cli: string;
  readonly key: string;
}

interface SignInDependencies {
  readonly auth: ClaudeAuth;
  readonly secrets: Secrets | null;
  readonly fetchFn: typeof fetch | undefined;
}

interface SignInRequest {
  readonly method: string;
  readonly key: string;
  readonly say: Say;
}

const CLI_SIGN_IN: Readonly<Record<string, CliSignIn>> = {
  openai: { cli: "codex", key: OPENAI_KEY },
  google: { cli: "agy", key: GOOGLE_KEY },
};

const USAGE: string =
  "usage: /login anthropic|openai|google subscription | api-key <key> (one at a time per provider)";

function cliSignInOf(provider: string): CliSignIn | undefined {
  return Object.hasOwn(CLI_SIGN_IN, provider) ? CLI_SIGN_IN[provider] : undefined;
}

async function loginSubscription(
  { auth, secrets }: SignInDependencies,
  say: Say,
): Promise<boolean> {
  auth.dropApiKey();
  let account = await auth.status();
  if (!account.loggedIn) {
    if (secrets === null || process.platform !== "win32") {
      return refuse(
        say,
        `Sign in to Claude Code in a terminal on the machine luxebots runs on:\n${auth.signInLine()}`,
      );
    }
    auth.cli.programPath();
    await say("Claude Code opened a window of its own: sign in there.");
    account = await auth.signIn();
  }
  if (!account.loggedIn) {
    return refuse(
      say,
      "anthropic: not signed in, the window was closed before the sign-in was done",
    );
  }
  return reply(say, `anthropic: using the subscription as ${account.email || "this account"}`);
}

async function loginAnthropic(
  dependencies: SignInDependencies,
  { method, key, say }: SignInRequest,
): Promise<boolean> {
  if (method === "api-key") {
    await dependencies.auth.setApiKey(key.trim());
    return reply(say, "anthropic: using your API key (billed per token); subscription signed out");
  }
  if (method !== "subscription") return refuse(say, USAGE);
  return loginSubscription(dependencies, say);
}

async function login(
  dependencies: SignInDependencies,
  argument: string,
  say: Say,
): Promise<boolean> {
  const [provider, rest] = splitFirstWord(argument.trim());
  const [method, key] = splitFirstWord(rest.trim());
  if (provider === "anthropic") return loginAnthropic(dependencies, { method, key, say });
  const signIn = cliSignInOf(provider);
  if (signIn === undefined || (method !== "api-key" && method !== "subscription"))
    return refuse(say, USAGE);
  const { secrets, fetchFn } = dependencies;
  if (secrets === null) return refuse(say, `${provider} is not available on this server`);
  if (method === "api-key") {
    await secrets.put(signIn.key, key.trim(), { fetchFn });
    return reply(
      say,
      `${provider}: using your API key (billed per token); put a role that only reads on it with /settings <role> ${provider}[/<model>]`,
    );
  }
  secrets.drop(signIn.key);
  return reply(
    say,
    `${provider}: using the subscription \`${signIn.cli}\` is signed in with (run \`${signIn.cli}\` once to sign in)`,
  );
}

async function logout(
  { auth, secrets }: SignInDependencies,
  argument: string,
  say: Say,
): Promise<boolean> {
  const provider = argument.trim();
  if (provider === "anthropic") return reply(say, `anthropic: ${await auth.logout()}`);
  const signIn = cliSignInOf(provider);
  if (signIn === undefined) return refuse(say, "usage: /logout anthropic|openai|google");
  if (secrets?.drop(signIn.key))
    return reply(say, `${provider}: API key dropped; the subscription is used`);
  return refuse(
    say,
    `${provider}: no API key was kept; the subscription is \`${signIn.cli}\`'s own: sign out there`,
  );
}

async function status(auth: ClaudeAuth, secrets: Secrets | null): Promise<string> {
  const { version, path, problem } = await auth.cli.view();
  const lines = [
    `luxebots ${VERSION}, ${problem ?? `Claude Code ${version ?? "(version unknown)"} (${path})`}`,
    `anthropic: ${describeForHumans(await auth.status())}`,
  ];
  for (const [provider, signIn] of Object.entries(CLI_SIGN_IN)) {
    if (secrets === null) lines.push(`${provider}: not on this server`);
    else if (secrets.has(signIn.key)) lines.push(`${provider}: API key`);
    else lines.push(`${provider}: subscription (the sign-in of \`${signIn.cli}\`)`);
  }
  return lines.join("\n");
}

export function authCommands(
  auth: ClaudeAuth,
  secrets: Secrets | null = null,
  fetchFn?: typeof fetch,
): Part {
  const dependencies: SignInDependencies = { auth, secrets, fetchFn };
  return {
    "/login": (argument: string, { say }: CommandCall): Promise<boolean> =>
      login(dependencies, argument, say),
    "/status": async (_argument: string, { say }: CommandCall): Promise<boolean> =>
      reply(say, await status(auth, secrets)),
    "/logout": (argument: string, { say }: CommandCall): Promise<boolean> =>
      logout(dependencies, argument, say),
  };
}
