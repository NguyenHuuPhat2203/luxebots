import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { type BrainResult, newBrainResult } from "../src/domain.ts";
import { Inbox } from "../src/inbox.ts";
import type { Mail } from "../src/mailbox.ts";
import { Box, tmpDir } from "./helpers.ts";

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
function scheduled(settings: object, box: Box, brain = new FakeBrain(summed())) {
  const root = tmpDir();
  writeFileSync(path.join(root, "inbox.json"), JSON.stringify(settings), "utf-8");
  const notes: string[] = [];
  const clock = { at: new Date(2026, 10, 16, 8) };
  const inbox = new Inbox(root, brain, (t) => notes.push(t), {
    source: box,
    now: () => clock.at,
  });
  const after = (seconds: number) => {
    clock.at = new Date(clock.at.getTime() + seconds * 1000);
  };
  return { inbox, notes, after, root };
}

test("test_round_runs_once_per_interval_of_the_injected_clock", async () => {
  const box = new Box();
  const { inbox, after } = scheduled({ source: "mock", interval_s: 60, digest_at: "23:59" }, box);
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
  await scheduled({ interval_s: 60 }, none).inbox.round();
  assert.equal(none.fetches, 0); // no mailbox chosen
  const off = new Box();
  await scheduled({ source: "mock", on: false }, off).inbox.round();
  assert.equal(off.fetches, 0); // the schedule is off
});

test("test_round_says_a_failure_once_until_a_round_works", async () => {
  const box = new Box();
  box.fails = "Microsoft is down";
  const { inbox, notes, after } = scheduled(
    { source: "mock", interval_s: 60, digest_at: "23:59" },
    box,
  );
  await inbox.round();
  assert.deepEqual(notes, ["inbox: could not fetch: Microsoft is down"]);
  after(60);
  await inbox.round();
  assert.equal(box.fetches, 2);
  assert.equal(notes.length, 1); // the same failure is not said again
  box.fails = "the token expired";
  after(60);
  await inbox.round();
  assert.equal(notes.length, 2); // another reason is
  assert.equal(notes[1], "inbox: could not fetch: the token expired");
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
  const { inbox } = scheduled({ source: "mock" }, box, new FakeBrain(summed(0.0625)));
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
  const { inbox } = scheduled({ source: "mock" }, box);
  const fetching = inbox.sync();
  await box.entered.promise; // the fetch holds the mailbox
  const switching = inbox.command("setup c t");
  box.release.resolve();
  await fetching;
  await switching;
  assert.ok(inbox.digest().endsWith("no mail"), inbox.digest()); // none of the old mailbox's mail
  await inbox.sync();
  assert.equal(box.cursors.at(-1), null); // nor its cursor
});
