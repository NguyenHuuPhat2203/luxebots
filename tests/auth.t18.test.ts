import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClaudeAuth } from "../src/auth.ts";
import type { Context } from "../src/context.ts";
import type { Orchestrator } from "../src/orchestrator/service.ts";
import type { Roster } from "../src/roster.ts";
import type { Settings } from "../src/settings.ts";
import { Commands } from "../src/ui/commands.ts";

test("test_login_command_takes_the_method_and_never_echoes_the_key", async () => {
  const said: string[] = [];
  const keys: string[] = [];
  const auth = {
    async setApiKey(key: string): Promise<void> {
      keys.push(key);
    },
  };
  const say = async (_chat: string, text: string): Promise<void> => {
    said.push(text);
  };
  const c = new Commands(
    auth as unknown as ClaudeAuth,
    null as unknown as Settings,
    null as unknown as Roster,
    null,
    null as unknown as Context,
    null as unknown as Orchestrator,
    say,
    () => {},
  );

  await c.run("/login");
  assert.ok((said.at(-1) as string).startsWith("usage:"));
  await c.run("/login api sk-ant-secret");

  assert.deepEqual(keys, ["sk-ant-secret"]);
  assert.ok(said.every((s) => !s.includes("sk-ant-secret")));
});
