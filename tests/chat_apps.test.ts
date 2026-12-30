import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { homeDir } from "../src/core/home.ts";
import { BotFile } from "../src/server/chat_apps/bot_file.ts";
import type { ChatBridge } from "../src/server/chat_apps/chat_bridge.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import {
  OUTBOX_IDLE_MS,
  Outbox,
  type OutboxRouting,
  type OutboxSending,
} from "../src/server/chat_apps/outbox.ts";
import { SlipBook } from "../src/server/chat_apps/slip_book.ts";
import { type BotApi, TelegramChat } from "../src/server/chat_apps/telegram_chat.ts";
import { secretRefusal } from "../src/server/commands/table.ts";
import type { Project } from "../src/server/project.ts";
import { isRecord } from "../src/std/values.ts";
import {
  checked,
  eventually,
  FakeAuth,
  isText,
  listOf,
  NullBridge,
  offlineChatParts,
  personalApp,
  shapeOf,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";

interface PersonCard {
  readonly id: string;
}

interface AppCard {
  readonly app: string;
  readonly label: string;
  readonly allow: PersonCard[];
}

type AppCards = Record<string, AppCard>;

const isPerson = shapeOf<PersonCard>({ id: isText });
const isCard = shapeOf<AppCard>({ app: isText, label: isText, allow: listOf(isPerson) });
const isCards = (value: unknown): value is AppCards =>
  isRecord(value) && Object.values(value).every(isCard);
const isStatusReply = shapeOf<{ status: AppCard }>({ status: isCard });
const isRefusal = shapeOf<{ error: string }>({ error: isText });

const cardsAt = async (url: string): Promise<AppCards> =>
  checked(await (await fetch(`${url}/api/connections`)).json(), isCards);

const LOGOUT = "logged out (fake)";

class LoggingOut extends FakeAuth {
  override async logout(): Promise<string> {
    return LOGOUT;
  }
}

interface ThreeApps {
  server: { url: string; close(): Promise<void> };
  lobby: (text: string, chat?: string) => Promise<Response>;
  said: (chat: string, act: () => Promise<unknown>) => Promise<string[]>;
  apps: ReadonlyMap<string, ChatBridge<string | number>>;
}

async function appsWithThree(): Promise<ThreeApps> {
  const directory = temporaryFolder();
  writeFileSync(
    path.join(homeDir(), "telegram.json"),
    JSON.stringify({ token: "t", allow: [42], owner: 42 }),
  );
  writeFileSync(
    path.join(homeDir(), "matrix.json"),
    JSON.stringify({ token: "t", allow: ["7"], owner: "7" }),
  );
  const brain = new FakeBrain();
  const builtIn = offlineChatParts(brain);
  let apps: ReadonlyMap<string, ChatBridge<string | number>> = new Map();
  const bots = (hub: Hub): ChatBridge<string | number>[] => {
    const made = [...builtIn.bots(hub), new NullBridge({ root: homeDir(), hub, name: "matrix" })];
    apps = new Map(made.map((bridge) => [bridge.name, bridge]));
    return made;
  };
  const { app, project } = personalApp(directory, brain, {
    inbox: builtIn.inbox,
    bots,
    auth: new LoggingOut(),
  });
  const server = await startServer(app);
  const lobby = (text: string, chat: string = ""): Promise<Response> =>
    fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, chat }),
    });
  const said = async (chat: string, act: () => Promise<unknown>): Promise<string[]> => {
    const queue = project.channels.subscribe();
    try {
      await act();
      const notices: string[] = [];
      while (queue.size > 0) {
        const message = await queue.get();
        if (message.type === "notify" && message.channel === chat) notices.push(message.text);
      }
      return notices;
    } finally {
      project.channels.unsubscribe(queue);
    }
  };
  return { server, lobby, said, apps };
}

test("test_a_third_app_is_listed_answers_where_it_was_typed_refuses_what_takes_a_token_in_its_chat_and_runs_what_the_web_types", async () => {
  const { server, lobby, said, apps } = await appsWithThree();
  const editor = (content: string): Promise<Response> =>
    fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stream: false, messages: [{ role: "user", content }] }),
    });
  try {
    const got = await cardsAt(server.url);
    assert.deepEqual(Object.keys(got), ["telegram", "discord", "matrix"]);
    assert.deepEqual(
      Object.values(got).map((s) => [s.app, s.label]),
      [
        ["telegram", "Telegram"],
        ["discord", "Discord"],
        ["matrix", "Matrix"],
      ],
    );
    const reply = await fetch(`${server.url}/api/connections/matrix`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "allow 7" }),
    });
    assert.deepEqual(
      checked(await reply.json(), isStatusReply).status.allow.map((person) => person.id),
      ["7"],
    );
    const rows = (await (await fetch(`${server.url}/api/commands`)).json()) as string[][];
    assert.ok(rows.some(([name]) => name === "/matrix"));
    assert.equal(rows.filter(([name]) => name === "/telegram").length, 1);

    const own = await said("web:7", () => lobby("/matrix", "web:7"));
    assert.equal(own.length, 1);
    assert.ok(own[0].startsWith("Matrix @"), own[0]);

    const telegram = apps.get("telegram") as TelegramChat;
    const matrix = apps.get("matrix") as NullBridge;
    const typed = (text: string): Promise<void> =>
      telegram.handle({ message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text } });
    const refused = (command: string, label: string): string[] => [
      `${command}: type it in the web UI (keys stay off ${label})`,
    ];
    assert.deepEqual(
      await said("telegram:42", () => typed("/discord allow 42")),
      refused("/discord", "Telegram"),
    );
    assert.deepEqual(
      await said("telegram:42", () => typed("/logout")),
      refused("/logout", "Telegram"),
    );
    assert.deepEqual(
      await said("matrix:9", () => matrix.hear("/telegram allow 1")),
      refused("/telegram", "Matrix"),
    );
    const after = await cardsAt(server.url);
    assert.deepEqual(after.discord.allow, []);
    assert.deepEqual(
      after.telegram.allow.map((person) => person.id),
      ["42"],
    );

    assert.deepEqual(await said("telegram:123", () => lobby("/logout anthropic", "telegram:123")), [
      `anthropic: ${LOGOUT}`,
    ]);
    await lobby("/discord allow 42", "telegram:123");
    const ran = await cardsAt(server.url);
    assert.deepEqual(
      ran.discord.allow.map((person) => person.id),
      ["42"],
    );
    const web = await said("", () => lobby("/matrix"));
    assert.ok(web[0].startsWith("Matrix @"), web[0]);

    const bad = await editor("/matrix token 123:abc");
    assert.equal(bad.status, 400);
    assert.ok(
      checked(await bad.json(), isRefusal).error.startsWith(
        "luxebots: bot tokens go in the web UI (Connections), not the editor.",
      ),
    );
    const ok = await editor("/search token");
    assert.equal(ok.status, 200);
    assert.ok(JSON.stringify(await ok.json()).includes('/search \\"token\\": nothing'));
    assert.equal((await editor("/matrix token x")).status, 400);
    assert.equal((await editor("/telegram token x")).status, 400);
  } finally {
    await server.close();
  }
});

test("test_the_token_refusal_names_apps_not_commands_and_a_chat_app_chat_only_loses_the_commands_that_take_a_bot_token", async () => {
  const REFUSED = [
    "/telegram token 1:a",
    "/discord  token x",
    "/matrix token x",
    "/zz token",
    "/TELEGRAM token x",
    "  /telegram token x",
    "/telegram\ttoken x",
    "/discord token\nx",
    "/slack token a b",
    "/matrix token",
  ];
  for (const said of REFUSED) {
    for (const via of ["app", "editor"] as const) {
      assert.equal(secretRefusal(said, via), "bot tokens go in the web UI (Connections)", said);
    }
    assert.equal(secretRefusal(said, "web"), null, `the web UI is the owner: ${said}`);
  }
  for (const said of [
    "/search token",
    "/learn token rotation",
    "/memory token",
    "/flow token x",
    "/telegram allow 1",
    "telegram token x",
    "/token",
    "/telegram tokens x",
    "/telegram  TOKEN x",
    "",
  ]) {
    assert.equal(secretRefusal(said, "app"), null, JSON.stringify(said));
  }

  const directory = temporaryFolder();
  writeFileSync(
    path.join(homeDir(), "telegram.json"),
    JSON.stringify({ token: "t", allow: [42], owner: 42 }),
  );
  const project = personalApp(directory, new FakeBrain()).project;
  const ran: string[] = [];
  const hub: Hub = {
    currentProject: (): Project => project,
    projects: (): Project[] => [project],
    command: async (_project: Project, text: string): Promise<void> => void ran.push(text),
    knownRepos: (): string[] => [],
    switchRepo: (): void => {},
    loggedIn: async (): Promise<boolean> => true,
    changed: (): void => {},
  };
  const bot: BotApi = {
    call: async (): Promise<unknown> => ({ username: "b" }),
    download: async (): Promise<Uint8Array> => new Uint8Array(),
  };
  const telegram = new TelegramChat(homeDir(), hub, { bot: (): BotApi => bot });
  const said = (text: string): Promise<void> =>
    telegram.handle({ message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text } });
  await said("/learn token rotation");
  await said("/telegram token 1:a");
  await said("/matrix token x");
  await said("/search token");
  assert.deepEqual(ran, ["/learn token rotation", "/search token"]);
});

test("test_an_outbox_follows_no_project_while_disconnected_and_forgets_a_chat_that_stays_quiet", async (context) => {
  const project = personalApp(temporaryFolder(), new FakeBrain()).project;
  const subscribe = context.mock.method(project.channels, "subscribe");
  let isConnected = false;
  let now = 0;
  const routing: OutboxRouting = {
    prefix: "fake:",
    book: new SlipBook(
      new BotFile<number>(path.join(temporaryFolder(), "fake.json"), (): void => {}),
      { projects: (): Project[] => [project], currentProject: (): Project => project },
      (): void => {},
    ),
    projects: (): Project[] => [project],
    reporting: (): boolean => false,
    reportChat: async (): Promise<null> => null,
    connected: (): boolean => isConnected,
    sending: (): boolean => true,
    mine: (): boolean => true,
    decided: (): void => {},
  };
  const sending: OutboxSending = {
    fail: (): void => {},
    split: (): string[] => [],
    sendText: async (): Promise<void> => {},
    writing: async (): Promise<void> => {},
    sendSlip: async (): Promise<void> => {},
    slipMeta: (): undefined => undefined,
  };
  const outbox = new Outbox(routing, sending, { now: (): number => now });
  outbox.out("fake:quiet");
  const stop = new AbortController();
  const flushing: Promise<void> = outbox.flushing(stop.signal);
  assert.equal(subscribe.mock.callCount(), 0);
  now = OUTBOX_IDLE_MS;
  outbox.out("fake:recent");
  isConnected = true;
  await eventually(
    "the quiet chat's outbox is dropped",
    (): boolean => outbox.get("fake:quiet") === undefined,
  );
  assert.equal(outbox.get("fake:quiet"), undefined);
  assert.ok(outbox.get("fake:recent"), "a chat used just now is kept");
  assert.equal(subscribe.mock.callCount(), 1);
  await project.channels.notify("fake:recent", "a line just published");
  await outbox.drained();
  assert.match(outbox.get("fake:recent")?.text ?? "", /a line just published/);
  stop.abort();
  outbox.stopPumps();
  await flushing;
});
