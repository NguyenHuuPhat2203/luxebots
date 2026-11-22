import assert from "node:assert/strict";
import { test } from "node:test";
import { authCommands } from "../src/ui/commands/auth.ts";
import { Commands } from "../src/ui/commands/index.ts";
import { FakeAuth, WEB } from "./helpers.ts";

test("test_login_command_takes_the_method_and_never_echoes_the_key", async () => {
  const said: string[] = [];
  const keys: string[] = [];
  class KeyAuth extends FakeAuth {
    override async setApiKey(key: string): Promise<void> {
      keys.push(key);
    }
  }
  const say = async (_chat: string, text: string): Promise<void> => {
    said.push(text);
  };
  const c = new Commands([authCommands(new KeyAuth())], say);

  await c.run("/login", WEB);
  assert.ok((said.at(-1) as string).startsWith("usage:"));
  await c.run("/login api sk-ant-secret", WEB);

  assert.deepEqual(keys, ["sk-ant-secret"]);
  assert.ok(said.every((s) => !s.includes("sk-ant-secret")));
});
