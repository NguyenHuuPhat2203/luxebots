/** /login /code /status /logout: the Claude Code identity the harness runs on; /gemini: the Gemini API key. */
import type { ClaudeAuth } from "../../brains/auth.ts";
import type { GeminiKey } from "../../brains/gemini.ts";
import { describe } from "../../core/domain.ts";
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
export function geminiCommands(key: GeminiKey | null): Part {
  if (key === null) return unavailableCommands(["/gemini"]);
  return {
    "/gemini": async (arg, { say }) => {
      const [sub, rest] = partition(arg.trim());
      if (sub === "key") {
        await key.set(rest);
        return say(
          "gemini: key kept; put a role that only reads on it with /settings <role> gemini[:<model>]",
        );
      }
      if (sub === "off") {
        const dropped = key.drop() ? "gemini: key dropped" : "gemini: no key was kept";
        return say(
          key.source() === "env" ? `${dropped}; GEMINI_API_KEY in ${key.envFile} stays` : dropped,
        );
      }
      if (sub !== "") return say("usage: /gemini [key <key> | off]");
      const from = key.source();
      if (from === "sealed") return say("gemini: a key is kept (sealed)");
      if (from === "env") return say(`gemini: the key is GEMINI_API_KEY of ${key.envFile}`);
      return say("gemini: no key (/gemini key <key>, or GEMINI_API_KEY in the home's .env)");
    },
  };
}
