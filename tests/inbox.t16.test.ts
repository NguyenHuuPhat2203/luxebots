import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { type BrainResult, newBrainResult, Role } from "../src/domain.ts";
import { type Config, Inbox, type Mail, MailSource } from "../src/inbox.ts";
import { Lobby } from "../src/lobby.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

// the settings are private: a test edits them as inbox.json would, after mails were synced
const config = (inbox: Inbox): Config => (inbox as unknown as { config: Config }).config;

class Box extends MailSource {
  /** what the next fetch brings */
  inbox: Mail[] = [];
  /** whole conversations as the mailbox knows them (older mails, other folders) */
  history: Record<string, Mail[]> = {};
  cursors: (string | null)[] = [];

  async changes(cursor: string | null): Promise<[Mail[], string]> {
    this.cursors.push(cursor);
    const out = this.inbox;
    this.inbox = [];
    return [out, `c${this.cursors.length}`];
  }

  async thread(thread: string): Promise<Mail[]> {
    return this.history[thread] ?? [];
  }
}

function summed(...mails: [string, boolean, string][]): BrainResult {
  const out = mails.map(([summary, needs_reply, story], i) => ({
    n: i + 1,
    summary,
    needs_reply,
    story,
  }));
  return newBrainResult({ session_id: "s", text: "", structured: { mails: out } });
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
  newBrainResult({ session_id: "s-r", text: "", structured });

test("test_mail_questions_go_to_an_agent_that_only_reads_mail", async () => {
  // With a mailbox set up, what is typed in the Inbox chat goes straight to the inbox's
  // agent, and the router sends mail questions from other chats there. The agent has no
  // file or shell tool and no repo settings: only tools that read mail, by the number the
  // human was shown. Nothing it has starts work on the code.
  const box = new Box();
  const notes: string[] = [];
  box.inbox = [OFFER];
  const brain = new FakeBrain(
    summed(["Minh offers 3% off", true, ""]),
    routed(ROUTE),
    newBrainResult({ session_id: "s-dev", text: "no mailbox yet" }),
    newBrainResult({ session_id: "s-desk", text: "#1 needs a reply" }),
    routed({ ...ROUTE, department: "inbox", model: "haiku" }),
    newBrainResult({ session_id: "s-desk2", text: "one mail" }),
  );
  const inbox = new Inbox(
    tmpDir(),
    brain,
    (t) => notes.push(t),
    box,
    () => new Date(2026, 10, 16, 8),
  );
  const sessions = new InMemorySessionStore();
  const human = new FakeHumanChannel();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {});
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());
  lobby.useInbox(inbox);

  async function ask(text: string, chat: string): Promise<void> {
    lobby.say(text, { chat });
    await orch.waitIdle();
  }

  await inbox.sync();
  await ask("mail?", "web:inbox"); // no mailbox set up: an ordinary message
  assert.ok(brain.requests.at(-1)?.tools.includes("Edit"));
  config(inbox).source = "mock"; // `mock` would clear the mails the test synced first
  await ask("mail nào cần trả lời?", "web:inbox");
  const desk = brain.requests.at(-1);
  assert.ok(desk); // no router call came before it
  assert.ok(desk.system_prompt.startsWith("You are the inbox desk"));
  assert.deepEqual(desk.tools, []);
  assert.equal(desk.claude_code, false);
  assert.deepEqual([desk.model, desk.effort], ["claude-haiku-5-5", "low"]);
  const fns = new Map(desk.functions.map((f) => [f.name, f.handler]));
  assert.deepEqual([...fns.keys()], ["inbox_list", "inbox_read", "inbox_calendar"]);
  const listed = await (fns.get("inbox_list") as (a: object) => Promise<string>)({
    needs_reply: true,
  });
  assert.ok(listed.includes("• #1 · needs reply · Minh"));
  assert.ok(listed.startsWith("--- mail list"));
  const read = fns.get("inbox_read") as (a: object) => Promise<string>;
  assert.ok((await read({ n: 1 })).includes("3% off if you confirm"));
  assert.ok((await read({ n: 9 })).includes("no mail #9"));
  // From another chat the router knows the inbox as a department.
  await ask("có mail nào của anh Minh không?", "vscode:1");
  assert.ok(brain.requests.at(-2)?.system_prompt.includes("inbox: the human's own e-mail"));
  assert.ok(brain.requests.at(-1)?.system_prompt.startsWith("You are the inbox desk"));
  assert.equal(sessions.get("department:inbox:vscode:1", Role.TECH_LEAD), "s-desk2");
  assert.deepEqual(orch.featureIds(), []);
});
