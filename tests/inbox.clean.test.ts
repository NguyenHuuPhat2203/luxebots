import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { type BrainResult, newBrainResult } from "../src/domain.ts";
import { GraphAuth } from "../src/graph.ts";
import { Inbox } from "../src/inbox.ts";
import { type Mail, MOCK_OWNER } from "../src/mail_source.ts";
import type { MailboxConfig } from "../src/mailboxes.ts";
import type { MailboxKind } from "../src/wire.ts";
import { Box, homeWith, tmpDir } from "./helpers.ts";

const MAIL: Mail = {
  id: "a",
  thread: "t",
  subject: "Hello",
  sender: "Minh <m@x>",
  received: "2026-11-15T03:00:00Z",
  body: "hi",
  to: "",
};

function summed(cost_usd = 0): BrainResult {
  const mails = [{ n: 1, summary: "A hello", needs_reply: false, story: "" }];
  return newBrainResult({ session_id: "s", text: "", structured: { mails }, cost_usd });
}

/** An inbox set up as inbox.json says (a mailbox chosen), with a clock the test moves. */
function scheduled(
  settings: object,
  box: Box,
  brain = new FakeBrain(summed()),
  kind: MailboxKind | null = "mock",
) {
  const root = homeWith(kind ? [kind] : [], settings);
  const notes: string[] = [];
  const clock = { at: new Date(2026, 10, 16, 8) };
  const inbox = new Inbox(root, brain, (t) => notes.push(t), {
    sources: { [kind ?? "mock"]: box },
    now: () => clock.at,
  });
  const after = (seconds: number) => {
    clock.at = new Date(clock.at.getTime() + seconds * 1000);
  };
  return { inbox, notes, after, root };
}

test("test_round_runs_once_per_interval_of_the_injected_clock", async () => {
  const box = new Box();
  const { inbox, after } = scheduled({ interval_s: 60, digest_at: "23:59" }, box);
  await inbox.round();
  assert.equal(box.fetches, 1);
  after(59);
  await inbox.round();
  assert.equal(box.fetches, 1); // not yet
  after(1);
  await inbox.round();
  assert.equal(box.fetches, 2); // 60 s after the first round
  await inbox.round();
  assert.equal(box.fetches, 2); // and the next one counts from that round
});

test("test_round_waits_for_a_mailbox_and_for_on", async () => {
  const none = new Box();
  await scheduled({ interval_s: 60 }, none, undefined, null).inbox.round();
  assert.equal(none.fetches, 0); // no mailbox chosen
  const off = new Box();
  await scheduled({ on: false }, off).inbox.round();
  assert.equal(off.fetches, 0); // the schedule is off
});

test("test_round_says_a_failure_once_until_a_round_works", async () => {
  const box = new Box();
  box.fails = "Microsoft is down";
  const { inbox, notes, after } = scheduled({ interval_s: 60, digest_at: "23:59" }, box);
  await inbox.round();
  assert.deepEqual(notes, ["inbox: could not fetch mock: Microsoft is down"]);
  after(60);
  await inbox.round();
  assert.equal(box.fetches, 2);
  assert.equal(notes.length, 1); // the same failure is not said again
  box.fails = "the token expired";
  after(60);
  await inbox.round();
  assert.equal(notes.length, 2); // another reason is
  assert.equal(notes[1], "inbox: could not fetch mock: the token expired");
  box.fails = "";
  box.inbox = [MAIL];
  after(60);
  await inbox.round();
  assert.equal(notes.length, 3); // the note of the mail that came in
  box.fails = "the token expired";
  after(60);
  await inbox.round();
  assert.equal(notes.length, 4); // a failure after a good round is news again
});

test("test_ready_once_a_mailbox_is_chosen_and_after_a_restart", async () => {
  const root = tmpDir();
  const make = () =>
    new Inbox(root, new FakeBrain(), () => {}, { now: () => new Date(2026, 10, 16) });
  const inbox = make();
  assert.equal(inbox.ready(), false);
  await inbox.command("mock");
  assert.equal(inbox.ready(), true);
  assert.equal(make().ready(), true);
});

test("test_the_cost_line_rounds_half_to_even", async () => {
  const box = new Box();
  box.inbox = [MAIL];
  const { inbox } = scheduled({}, box, new FakeBrain(summed(0.0625)));
  const reply = await inbox.command("");
  assert.ok(reply.endsWith("(model cost of the inbox so far: $0.062)"), reply); // not 0.063
  assert.equal(inbox.status().cost_usd, 0.0625);
});

/** A mailbox whose fetch stays in flight until the test lets it finish. */
class Slow extends Box {
  readonly entered = Promise.withResolvers<void>();
  readonly release = Promise.withResolvers<void>();

  override async changes(cursor: string | null): Promise<[Mail[], string]> {
    this.entered.resolve();
    await this.release.promise;
    return super.changes(cursor);
  }
}

test("test_switching_mailboxes_waits_for_the_fetch_in_flight", async () => {
  const box = new Slow();
  box.inbox = [MAIL];
  const { inbox } = scheduled({}, box, undefined, "outlook");
  const fetching = inbox.sync();
  await box.entered.promise; // the fetch holds the mailbox
  const switching = inbox.command("outlook c t");
  box.release.resolve();
  await fetching;
  await switching;
  assert.ok(inbox.digest().endsWith("no mail"), inbox.digest()); // none of the old mailbox's mail
  await inbox.sync();
  assert.equal(box.cursors.at(-1), null); // nor its cursor
});

/** The Microsoft sign-in without a browser: the redirect arrives when the test says so. */
function microsoft() {
  const claims = Buffer.from(JSON.stringify({ preferred_username: "me@x" })).toString("base64url");
  const answer = {
    access_token: "at",
    refresh_token: "rt",
    expires_in: 3600,
    id_token: `h.${claims}.s`,
  };
  const http = (async () => new Response(JSON.stringify(answer))) as unknown as typeof fetch;
  const opened = Promise.withResolvers<void>();
  const arrive = Promise.withResolvers<void>();
  const open = async (url: string) => {
    const q = new URL(url).searchParams;
    const port = new URL(q.get("redirect_uri") as string).port;
    opened.resolve();
    void arrive.promise.then(() =>
      fetch(`http://127.0.0.1:${port}/?code=x&state=${q.get("state")}`).catch(() => {}),
    );
  };
  const auths: GraphAuth[] = [];
  const signIn = (_kind: "outlook" | "gmail", file: string, box: MailboxConfig) => {
    const auth = new GraphAuth(file, box.client_id, box.tenant_id, http, open);
    auths.push(auth);
    return auth;
  };
  return { signIn, opened: opened.promise, arrive: arrive.resolve, auths };
}

test("test_a_new_microsoft_app_does_not_use_the_old_apps_token", async () => {
  const ms = microsoft();
  const root = tmpDir();
  const inbox = new Inbox(root, new FakeBrain(summed()), () => {}, { signIn: ms.signIn });
  await inbox.command("outlook a t");
  const login = inbox.command("login");
  await ms.opened;
  ms.arrive();
  assert.match(await login, /signed in to Microsoft as me@x/);
  assert.equal(await ms.auths.at(-1)?.token(), "at");
  await inbox.command("outlook b c");
  await assert.rejects(ms.auths.at(-1)?.token() as Promise<string>, /not signed in/);
});

test("test_a_sign_in_that_ends_after_the_mailbox_changed_saves_nothing", async () => {
  const ms = microsoft();
  const root = tmpDir();
  const inbox = new Inbox(root, new FakeBrain(summed()), () => {}, { signIn: ms.signIn });
  await inbox.command("outlook a t");
  const login = inbox.command("login");
  await ms.opened;
  await inbox.command("mock");
  ms.arrive();
  assert.match(await login, /changed during the sign-in/);
  assert.deepEqual(inbox.status().mailboxes, [{ kind: "mock", owner: MOCK_OWNER, error: "" }]);
  assert.equal(existsSync(path.join(root, "outlook.token")), false);
});
