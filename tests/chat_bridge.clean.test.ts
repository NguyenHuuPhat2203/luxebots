import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ChatBridge, type Hub } from "../src/ui/chat_bridge.ts";
import { TelegramChat } from "../src/ui/telegram_chat.ts";
import { tmpDir } from "./helpers.ts";

const hub = (command: Hub["command"] = async () => {}): Hub => ({
  current: () => {
    throw new Error("unused");
  },
  projects: () => [],
  command,
  known: () => [],
  switch: () => {},
  loggedIn: async () => true,
  lines: () => {
    throw new Error("unused");
  },
  changed: () => {},
});

/** A transport that does nothing but bring its own steps to reach the bot. */
class Steps extends ChatBridge<string> {
  protected readonly noBot = "no bot";
  protected readonly hello = null;
  constructor(root: string) {
    super(root, hub(), "fake");
  }
  protected override get reach(): string {
    return "STEPS: join a server";
  }
  protected get connected(): boolean {
    return true;
  }
  protected async serve(): Promise<void> {}
  protected async sendText(): Promise<void> {}
  protected split(text: string): string[] {
    return [text];
  }
  protected async writing(): Promise<void> {}
  protected async sendSlip(): Promise<void> {}
  protected reportChat(user: string): string {
    return `fake:${user}`;
  }
  protected parseUser(text: string): string | null {
    return text || null;
  }
  protected async connect(): Promise<{ name: string; link: string }> {
    return { name: "bot", link: "" };
  }
  protected drop(): void {}
}

test("test_a_transports_reach_steps_follow_the_base_class_sentences", async () => {
  const bridge = new Steps(tmpDir());
  const said = await bridge.command("token abc");
  assert.equal(said, "connected as @bot. STEPS: join a server");
  assert.ok((await bridge.command("")).endsWith(". To reach it: STEPS: join a server"));
  await bridge.command("allow 7");
  assert.ok(!(await bridge.command("")).includes("To reach it"));
});

test("test_a_failed_telegram_update_is_kept_in_error", async () => {
  const dir = tmpDir();
  writeFileSync(path.join(dir, "telegram.json"), JSON.stringify({ token: "t", allow: [42] }));
  const sent: unknown[] = [];
  const tg = new TelegramChat(
    dir,
    hub(async () => {
      throw new Error("boom");
    }),
    () => ({
      call: async (method) => {
        sent.push(method);
        return {};
      },
      download: async () => new Uint8Array(),
    }),
  );
  // `current()` throws first: any failure inside the update must be recorded, not only sent
  await tg.handle({
    update_id: 1,
    message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text: "hi" },
  });
  assert.equal(tg.error, "event: unused");
  assert.deepEqual(sent, ["sendMessage"]);
});
