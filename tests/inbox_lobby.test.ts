import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import type { Lobby } from "../src/chat/lobby.ts";
import { type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { Inbox } from "../src/mail/inbox.ts";
import type { Mail } from "../src/mail/source.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import {
  lobbyDependencies,
  newLobby,
  ScriptedMailSource,
  temporaryFolder,
} from "./support/helpers.ts";

function summed(...mails: [string, boolean, string][]): BrainResult {
  const out = mails.map(([summary, needsReply, story], i) => ({
    n: i + 1,
    summary,
    needsReply: needsReply,
    story,
  }));
  return newBrainResult({ sessionId: "s", text: "", structured: { mails: out } });
}

const OFFER: Mail = {
  id: "a",
  thread: "q",
  subject: "RE: Quote",
  sender: "Minh <m@x>",
  received: "2026-11-15T03:00:00Z",
  body: "3% off if you confirm",
  recipients: "",
};

const ROUTE = { department: "it-department", model: "sonnet", effort: "medium", flow: "none" };

const routed = (structured: unknown): BrainResult =>
  newBrainResult({ sessionId: "s-r", text: "", structured });

test("test_mail_questions_go_to_an_agent_that_only_reads_mail_and_no_one_in_discord_reaches_it", async () => {
  const box = new ScriptedMailSource();
  const notes: string[] = [];
  box.inbox = [OFFER];
  const brain = new FakeBrain(
    routed(ROUTE),
    newBrainResult({ sessionId: "s-dev", text: "no mailbox yet" }),
    summed(["Minh offers 3% off", true, ""]),
    newBrainResult({ sessionId: "s-desk", text: "#1 needs a reply" }),
    routed({ ...ROUTE, department: "inbox", model: "haiku" }),
    newBrainResult({ sessionId: "s-desk2", text: "one mail" }),
  );
  const root = temporaryFolder();
  const inboxOf = (): Inbox =>
    new Inbox(root, brain, (t) => notes.push(t), {
      sources: { mock: box },
      now: () => new Date(2026, 10, 16, 8),
    });
  const sessions = new InMemorySessionStore();
  const human = new FakeChatHumans();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    null,
    lobbyDependencies(),
  );
  const lobbyOf = (inbox: Inbox): Lobby =>
    newLobby(orch, brain, sessions, human, { ...lobbyDependencies(), desk: inbox.desk });
  const first = inboxOf();
  let lobby = lobbyOf(first);

  async function ask(text: string, chat: string): Promise<void> {
    lobby.say(text, { chat });
    await orch.waitIdle();
  }

  await ask("mail?", "web:inbox");
  assert.ok(brain.requests.at(-1)?.access.tools.includes("Edit"));
  const mock = { clientId: "", tenantId: "", client_secret: "", owner: "" };
  writeFileSync(path.join(root, "inbox.json"), JSON.stringify({ mailboxes: { mock } }));
  const second = inboxOf();
  await second.sync();
  lobby = lobbyOf(second);
  await ask("mail nào cần trả lời?", "web:inbox");
  const desk = brain.requests.at(-1);
  assert.ok(desk, "no router call came before it");
  assert.ok(desk.systemPrompt.startsWith("You are the inbox desk"));
  assert.deepEqual(desk.access.tools, []);
  assert.equal(desk.claudeCode, false);
  assert.deepEqual([desk.model, desk.effort], ["haiku", "low"]);
  const fns = new Map(desk.access.functions.map((f) => [f.name, f.handler]));
  assert.deepEqual([...fns.keys()], ["inbox_list", "inbox_read", "inbox_calendar"]);
  const listed = await (fns.get("inbox_list") as (query: object) => Promise<string>)({
    needsReply: true,
  });
  assert.ok(listed.includes("• #1 · needs reply · Minh"));
  assert.ok(listed.startsWith("--- mail list"));
  const read = fns.get("inbox_read") as (query: object) => Promise<string>;
  assert.ok((await read({ n: 1 })).includes("3% off if you confirm"));
  assert.ok((await read({ n: 9 })).includes("no mail #9"));
  const none = await read({ n: null });
  assert.ok(none.includes("no mail #:") && !none.includes("None"), "a JSON null is no number");
  await ask("có mail nào của anh Minh không?", "vscode:1");
  assert.ok(brain.requests.at(-2)?.systemPrompt.includes("inbox: the human's own e-mail"));
  assert.ok(brain.requests.at(-1)?.systemPrompt.startsWith("You are the inbox desk"));
  assert.equal(
    sessions.get("vscode:1", "department:inbox"),
    "s-desk2",
    "its own session in the chat",
  );
  assert.ok(
    sessions.openRoles("vscode:1").includes("department:inbox"),
    "so /new and /compact reach it",
  );
  assert.deepEqual(orch.featureIds(), []);
  {
    const box = new ScriptedMailSource();
    box.inbox = [OFFER];
    const named = routed({ ...ROUTE, department: "inbox" });
    const answer = newBrainResult({ sessionId: "s-dev", text: "not here" });
    const brain = new FakeBrain(
      summed(["Minh offers 3% off", true, ""]),
      named,
      answer,
      named,
      answer,
    );
    const root = temporaryFolder();
    const mock = { clientId: "", tenantId: "", client_secret: "", owner: "" };
    writeFileSync(path.join(root, "inbox.json"), JSON.stringify({ mailboxes: { mock } }));
    const inbox = new Inbox(root, brain, () => {}, { sources: { mock: box } });
    await inbox.sync();
    assert.ok(
      inbox.desk.ready(),
      "the owner's desk is there: they are kept from it, not missing it",
    );
    const sessions = new InMemorySessionStore();
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDependencies(),
      desk: inbox.desk,
    });
    for (const seat of ["guest", "member"] as const) {
      await lobby.say("u9: any mail from Minh?", { chat: `discord:${seat}`, seat }).promise;
      const [router, answer] = brain.requests.slice(-2);
      assert.ok(!router.systemPrompt.includes("inbox: the human's own e-mail"));
      assert.ok(!answer.systemPrompt.startsWith("You are the inbox desk"));
      assert.ok(!answer.access.functions.some((f) => f.name.startsWith("inbox_")), seat);
    }
  }
});
