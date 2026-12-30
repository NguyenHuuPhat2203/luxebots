import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { FakeBrain } from "../src/brains/brain.ts";
import { homeDir } from "../src/core/home.ts";
import { Secrets } from "../src/core/secrets.ts";
import { type BotApi, TelegramChat } from "../src/server/chat_apps/telegram_chat.ts";
import { personalApp, tmpDir } from "./support/helpers.ts";

test("test_the_servers_clock_looks_at_the_secrets_file_so_a_change_from_the_cli_reaches_the_bot", async () => {
  const secrets = Secrets.in(homeDir());
  const made: string[] = [];
  const bot = (token: string): BotApi => {
    made.push(token);
    return {
      call: async (method) => {
        if (method === "getMe") return { username: `bot_${token}` };
        await sleep(20); // a long poll that comes back empty
        return [];
      },
      download: async () => new Uint8Array(),
    };
  };
  const built: TelegramChat[] = [];
  const { app } = personalApp(tmpDir(), new FakeBrain(), {
    secrets,
    period: 0.05,
    bots: (hub) => {
      built.push(new TelegramChat(homeDir(), hub, { bot, secrets }));
      return built;
    },
  });
  await app.start();
  try {
    // `luxebots secret set telegram.token` in another process: a new object over the same file
    Secrets.in(homeDir()).set("telegram.token", "from-the-cli");
    for (let i = 0; i < 400 && !made.includes("from-the-cli"); i++) await sleep(50);
    assert.deepEqual(made, ["from-the-cli"]);
    const [telegram] = built;
    assert.equal(telegram.status().connected, true);
    Secrets.in(homeDir()).drop("telegram.token");
    for (let i = 0; i < 400 && telegram.status().connected; i++) await sleep(50);
    assert.equal(telegram.status().connected, false); // dropped: the bot stops
  } finally {
    await app.stop();
  }
});
