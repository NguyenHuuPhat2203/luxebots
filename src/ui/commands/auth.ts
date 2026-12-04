/** /login /code /status /logout: the Claude Code identity the harness runs on; /gemini: the Gemini API key (kept in the home's `Secrets`). */
import type { ClaudeAuth } from "../../brains/auth.ts";
import { GEMINI_KEY } from "../../brains/gemini.ts";
import { describe } from "../../core/domain.ts";
import type { Secrets } from "../../core/secrets.ts";
import { pyReprJson } from "../../std/compat.ts";
import { type Part, partition, type Say, unavailableCommands } from "./part.ts";

/** Never echoes `arg`: for `api` it is the key. Commands are not logged. */
async function login(auth: ClaudeAuth, arg: string, say: Say): Promise<void> {
  const [method, key] = partition(arg);
  if (method === "api") {
    await auth.setApiKey(key);
    await say("using your Anthropic API key (billed per token); subscription signed out");
  } else if (method === "subscription") {
    auth.dropApiKey();
    const s = await auth.status();
    if (s.loggedIn) {
      await say(`using the subscription as ${s.email || "this account"}`);
      return;
    }
    const url = await auth.startLogin();
    await say(`Open this link, sign in, then paste the code in the login box:\n${url}`);
  } else {
    await say("usage: /login subscription | /login api <key> (only one is active)");
  }
}

export function authCommands(auth: ClaudeAuth): Part {
  return {
    "/login": (arg, { say }) => login(auth, arg, say),
    "/code": async (arg, { say }) => {
      const s = await auth.submitCode(arg);
      const who = s.email || s.authMethod;
      await say(s.loggedIn ? `logged in as ${who}` : `login failed: ${pyReprJson(s)}`);
    },
    "/status": async (_arg, { say }) => say(describe(await auth.status())),
    "/logout": async (_arg, { say }) => say(await auth.logout()),
  };
}

/**
 * `/gemini`: whether a key is kept; `key <key>` keeps one once Google takes it (never echoed);
 * `off` drops it. Null: no Gemini here (a company server).
 */
export function geminiCommands(secrets: Secrets | null, fetchFn?: typeof fetch): Part {
  if (secrets === null) return unavailableCommands(["/gemini"]);
  return {
    "/gemini": async (arg, { say }) => {
      const [sub, rest] = partition(arg.trim());
      if (sub === "key") {
        await secrets.put(GEMINI_KEY, rest.trim(), { fetchFn });
        return say(
          "gemini: key kept; put a role that only reads on it with /settings <role> gemini[:<model>]",
        );
      }
      if (sub === "off") {
        return say(secrets.drop(GEMINI_KEY) ? "gemini: key dropped" : "gemini: no key was kept");
      }
      if (sub !== "") return say("usage: /gemini [key <key> | off]");
      if (secrets.get(GEMINI_KEY) !== null) return say("gemini: a key is kept");
      return say("gemini: no key (/gemini key <key>)");
    },
  };
}
