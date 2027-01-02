import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { FakeBrain } from "../src/brains/brain.ts";
import { homeDir } from "../src/core/home.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { type BotApi, TelegramChat } from "../src/server/chat_apps/telegram_chat.ts";
import { eventually, personalApp, temporaryFolder } from "./support/helpers.ts";

const EMPTY_POLL_MS = 20;
const RELOAD_TIMEOUT_MS = 20_000;
const SERVER_PERIOD_S = 0.05;

test("test_the_servers_clock_looks_at_the_secrets_file_so_a_change_from_the_cli_reaches_the_bot", async () => {
  const secrets: Secrets = Secrets.inHome(homeDir());
  const made: string[] = [];
  const bot = (token: string): BotApi => {
    made.push(token);
    return {
      call: async (method: string): Promise<unknown> => {
        if (method === "getMe") return { username: `bot_${token}` };
        await sleep(EMPTY_POLL_MS);
        return [];
      },
      download: async (): Promise<Uint8Array> => new Uint8Array(),
    };
  };
  const built: TelegramChat[] = [];
  const { app } = personalApp(temporaryFolder(), new FakeBrain(), {
    secrets,
    clockPeriodSeconds: SERVER_PERIOD_S,
    bots: (hub: Hub): TelegramChat[] => {
      built.push(new TelegramChat(homeDir(), hub, { bot, secrets }));
      return built;
    },
  });
  await app.start();
  try {
    Secrets.inHome(homeDir()).set("telegram.token", "from-the-cli");
    await eventually(
      "the change reaches the bot",
      () => made.includes("from-the-cli"),
      RELOAD_TIMEOUT_MS,
    );
    assert.deepEqual(made, ["from-the-cli"], "set by another object over the same file");
    const [telegram] = built;
    assert.equal(telegram.status().connected, true);
    Secrets.inHome(homeDir()).drop("telegram.token");
    await eventually(
      "the change reaches the bot",
      () => !telegram.status().connected,
      RELOAD_TIMEOUT_MS,
    );
    assert.equal(telegram.status().connected, false, "a dropped token stops the bot");
  } finally {
    await app.stop();
  }
});
