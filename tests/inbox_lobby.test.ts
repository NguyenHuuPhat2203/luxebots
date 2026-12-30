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
import { lobbyDeps, newLobby, ScriptedMailSource, tmpDir } from "./support/helpers.ts";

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
  to: "",
};

const ROUTE = { department: "it-department", model: "sonnet", effort: "medium", flow: "none" };

const routed = (structured: unknown): BrainResult =>
  newBrainResult({ sessionId: "s-r", text: "", structured });

test("test_mail_questions_go_to_an_agent_that_only_reads_mail_and_no_one_in_discord_reaches_it", async () => {
  // mail questions go to an agent that only reads mail
  // With a mailbox set up, what is typed in the Inbox chat goes straight to the inbox's
  // agent, and the router sends mail questions from other chats there. The agent has no
  // file or shell tool and no repo settings: only tools that read mail, by the number the
  // human was shown. Nothing it has starts work on the code.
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
  const root = tmpDir();
  const inboxOf = (): Inbox =>
    new Inbox(root, brain, (t) => notes.push(t), {
      sources: { mock: box },
      now: () => new Date(2026, 10, 16, 8),
    });
  const sessions = new InMemorySessionStore();
  const human = new FakeChatHumans();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const lobbyOf = (inbox: Inbox): Lobby =>
    newLobby(orch, brain, sessions, human, { ...lobbyDeps(), desk: inbox.desk });
  const first = inboxOf();
  let lobby = lobbyOf(first);

  async function ask(text: string, chat: string): Promise<void> {
    lobby.say(text, { chat });
    await orch.waitIdle();
  }

  await ask("mail?", "web:inbox"); // no mailbox set up: an ordinary message
  assert.ok(brain.requests.at(-1)?.tools.includes("Edit"));
  // inbox.json now names the mock mailbox (`/inbox mock` would seed its own mails)
  const mock = { clientId: "", tenantId: "", client_secret: "", owner: "" };
  writeFileSync(path.join(root, "inbox.json"), JSON.stringify({ mailboxes: { mock } }));
  const second = inboxOf();
  await second.sync();
  lobby = lobbyOf(second);
  await ask("mail nào cần trả lời?", "web:inbox");
  const desk = brain.requests.at(-1);
  assert.ok(desk); // no router call came before it
  assert.ok(desk.systemPrompt.startsWith("You are the inbox desk"));
  assert.deepEqual(desk.tools, []);
  assert.equal(desk.claudeCode, false);
  assert.deepEqual([desk.model, desk.effort], ["haiku", "low"]);
  const fns = new Map(desk.functions.map((f) => [f.name, f.handler]));
  assert.deepEqual([...fns.keys()], ["inbox_list", "inbox_read", "inbox_calendar"]);
  const listed = await (fns.get("inbox_list") as (a: object) => Promise<string>)({
    needsReply: true,
  });
  assert.ok(listed.includes("• #1 · needs reply · Minh"));
  assert.ok(listed.startsWith("--- mail list"));
  const read = fns.get("inbox_read") as (a: object) => Promise<string>;
  assert.ok((await read({ n: 1 })).includes("3% off if you confirm"));
  assert.ok((await read({ n: 9 })).includes("no mail #9"));
  const none = await read({ n: null });
  assert.ok(none.includes("no mail #:") && !none.includes("None")); // a JSON null is no number
  // From another chat the router knows the inbox as a department.
  await ask("có mail nào của anh Minh không?", "vscode:1");
  assert.ok(brain.requests.at(-2)?.systemPrompt.includes("inbox: the human's own e-mail"));
  assert.ok(brain.requests.at(-1)?.systemPrompt.startsWith("You are the inbox desk"));
  assert.equal(sessions.get("vscode:1", "department:inbox"), "s-desk2"); // its own session in the chat
  assert.ok(sessions.open("vscode:1").includes("department:inbox")); // so /new and /compact reach it
  assert.deepEqual(orch.featureIds(), []);
  // no one in a discord server reaches the owners mail
  {
    const box = new ScriptedMailSource();
    box.inbox = [OFFER];
    const named = routed({ ...ROUTE, department: "inbox" }); // a router that names it anyway
    const answer = newBrainResult({ sessionId: "s-dev", text: "not here" });
    const brain = new FakeBrain(
      summed(["Minh offers 3% off", true, ""]),
      named,
      answer,
      named,
      answer,
    );
    const root = tmpDir();
    const mock = { clientId: "", tenantId: "", client_secret: "", owner: "" };
    writeFileSync(path.join(root, "inbox.json"), JSON.stringify({ mailboxes: { mock } }));
    const inbox = new Inbox(root, brain, () => {}, { sources: { mock: box } });
    await inbox.sync();
    assert.ok(inbox.desk.ready()); // the owner's desk is there: they are kept from it, not missing it
    const sessions = new InMemorySessionStore();
    const human = new FakeChatHumans();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDeps(),
      desk: inbox.desk,
    });
    for (const seat of ["guest", "member"] as const) {
      await lobby.say("u9: any mail from Minh?", { chat: `discord:${seat}`, seat }).promise;
      const [router, answer] = brain.requests.slice(-2);
      assert.ok(!router.systemPrompt.includes("inbox: the human's own e-mail"));
      assert.ok(!answer.systemPrompt.startsWith("You are the inbox desk"));
      assert.ok(!answer.functions.some((f) => f.name.startsWith("inbox_")), seat);
    }
  }
});
