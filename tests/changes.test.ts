import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Changes, changeKey } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type CheckResult, FILE, selfPass } from "../src/core/flow.ts";
import { until } from "./support/hand.ts";
import { AUTO, CHAT, chatEnv, GREEN, node } from "./support/writer.ts";

test("test_a_first_write_opens_a_change_and_the_next_turns_add_to_it", async () => {
  const e = chatEnv();
  await e.turn({}, 0.5); // wrote nothing: nothing opened
  assert.deepEqual(e.changes.all(), []);
  await e.turn({ "a.txt": "one\n" }, 0.25);
  await e.turn({ "b.txt": "two\ntwo\n" }, 0.5);
  const [c, ...more] = e.changes.all();
  assert.equal(more.length, 0);
  assert.equal(c.state, "open");
  assert.equal(c.chat, CHAT);
  assert.deepEqual(c.files, [
    { file: "a.txt", removed: 0, added: 1 },
    { file: "b.txt", removed: 0, added: 2 },
  ]);
  assert.equal(c.turns, 2);
  assert.equal(c.cost_usd, 0.75); // the turn that wrote nothing was not part of it
  assert.deepEqual(
    e.human.slips.map(([chat, kind, key]) => [chat, kind, key]),
    [
      [CHAT, "change", changeKey(c.id)],
      [CHAT, "change", changeKey(c.id)], // the same change, its slip put up again
    ],
  );
  assert.deepEqual(e.human.settled, [[CHAT, "change", changeKey(c.id), null]]); // withdrawn while the turn ran
});

test("test_a_green_change_passes_on_its_own_when_the_repo_opted_in", async () => {
  const e = chatEnv(AUTO);
  await e.turn({ "a.txt": "x\n" });
  const [c] = e.changes.all();
  assert.equal(c.state, "auto");
  assert.equal(c.by, "checks");
  assert.equal(c.reason, "checks passed: tests");
  assert.equal(c.rounds.length, 1);
  assert.deepEqual(e.human.slips, []); // no slip
  assert.deepEqual(e.changes.slips(), []);
  assert.ok(
    e.human.notices.some(([, t]) => t === `change #${c.id}: checks passed: tests; kept on its own`),
  );
  assert.ok(!existsSync(path.join(e.state, "undo", "chat-web-1", String(c.id)))); // nothing left to put back
});

const WAITS: [string, string, Record<string, string>, (e: ReturnType<typeof chatEnv>) => void][] = [
  ["the repo did not opt in", GREEN, { "a.txt": "x\n" }, () => {}],
  [
    "a check fails",
    `auto_approve_change = true\n[checks.tests]\nrun = ${node("process.exit(1)")}\n`,
    { "a.txt": "x\n" },
    () => {},
  ],
  ["no check is declared", "auto_approve_change = true\n", { "a.txt": "x\n" }, () => {}],
  [
    "the change gate holds a path",
    `${AUTO}[change_gate]\npaths = ["secret/"]\n`,
    { "secret/k.txt": "x\n" },
    () => {},
  ],
  [
    "an existing test is edited",
    AUTO,
    { "tests/a.test.ts": "new\n" },
    (e) => e.put("tests/a.test.ts", "old\n"),
  ],
  ["it edits the checks file", AUTO, { [FILE]: `${AUTO}# a comment\n` }, () => {}],
];

for (const [why, toml, files, before] of WAITS) {
  test(`test_a_change_waits_with_a_slip_when ${why}`, async () => {
    const e = chatEnv(toml);
    before(e);
    await e.turn(files);
    const [c] = e.changes.all();
    assert.equal(c.state, "open");
    assert.deepEqual(e.human.slips, [[CHAT, "change", changeKey(c.id)]]);
    assert.equal(e.changes.slips().length, 1);
    assert.equal(e.changes.asking(CHAT), changeKey(c.id));
  });
}

test("test_a_change_a_member_asked_for_waits_for_the_owner_even_when_the_repo_opted_in", async () => {
  const e = chatEnv(AUTO);
  e.brain.script = { "a.txt": "x\n" };
  const turn = e.lobby.say("u1: do it", { chat: CHAT, seat: "member" });
  await until(() => e.human.slips.length === 1);
  const [, kind, key] = e.human.slips[0];
  assert.equal(kind, "tool"); // the checks run what the turn wrote: they wait for the owner too
  e.approvals.answer(CHAT, key, { approved: true });
  await turn.promise;
  await e.orch.waitIdle();
  const [c] = e.changes.all();
  assert.equal(c.state, "open");
  assert.deepEqual(e.human.slips.slice(1), [[CHAT, "change", changeKey(c.id)]]);
});

test("test_a_slip_names_what_is_held_and_the_checks", async () => {
  const e = chatEnv(`${AUTO}[change_gate]\npaths = ["secret/"]\n`);
  await e.turn({ "secret/k.txt": "x\n" });
  const [ask] = e.changes.slips();
  assert.equal(ask.kind, "change");
  assert.equal(ask.gate, null); // a chat's change is at no feature gate
  assert.equal(ask.channel, CHAT);
  assert.match(ask.text, /Look at these first:\n- touches secret\/k\.txt \(secret\/\)/);
  assert.match(ask.text, /- tests: passed/);
  const data = ask.data as {
    held: string[];
    checks: { name: string; ok: boolean }[];
    rounds: number;
  };
  assert.deepEqual(data.held, ["touches secret/k.txt (secret/)"]);
  assert.deepEqual(data.checks, [{ name: "tests", ok: true }]);
  assert.equal(data.rounds, 1);
});

test("test_checks_that_ran_before_the_last_write_do_not_let_a_change_pass", async () => {
  const e = chatEnv(AUTO);
  e.brain.after = { "late.txt": "written after the checks\n" };
  await e.turn({ "a.txt": "x\n" });
  const [c] = e.changes.all();
  assert.equal(c.state, "open"); // the green round was before late.txt
  assert.equal(c.rounds.length, 1);
  assert.match(e.changes.slips()[0].text, /Checks, round 1 \(the developer wrote after them\)/);
});

test("test_a_change_that_edits_the_checks_file_runs_no_check_until_a_human_approves_it", async () => {
  const e = chatEnv(GREEN);
  const ran = () => existsSync(path.join(e.repo, "ran.txt"));
  const said = () => e.human.notices.map(([, t]) => t);
  // the developer writes a check of its own: a command no human has read yet
  const own = `[checks.tests]\nrun = ${node("require('fs').writeFileSync('ran.txt', 'x')")}\n`;
  await e.turn({ [FILE]: own });
  assert.ok(!ran());
  const why = `checks not run: this change edits ${FILE}; once it is approved, the next change runs them`;
  assert.ok(said().includes(why));
  assert.ok(!said().some((t) => t.startsWith("checks passed")));
  await e.turn({ "a.txt": "x\n" }); // a later turn of the same change
  assert.ok(!ran());
  const [c] = e.changes.all();
  assert.equal(c.state, "open");
  assert.deepEqual(c.rounds, []);
  e.changes.answer(CHAT, changeKey(c.id), true, "");
  await e.turn({ "b.txt": "y\n" }); // a human read it: the next change runs it
  assert.ok(ran());
});

test("test_a_checks_file_that_does_not_load_is_said_in_the_chat_and_the_change_waits", async () => {
  const e = chatEnv("[checks.tests]\ntimeout = 5\n"); // a check with no command
  await e.turn({ "a.txt": "x\n" });
  const said = e.human.notices.map(([, t]) => t);
  assert.ok(said.includes(`checks not run: ${FILE}: checks.tests: no run`), said.join("\n"));
  const [c] = e.changes.all();
  assert.equal(c.state, "open");
  assert.equal(e.changes.asking(CHAT), changeKey(c.id));
});

test("test_a_stopped_turn_still_leaves_its_change_to_be_decided", async () => {
  const e = chatEnv(AUTO);
  e.brain.hang = true;
  e.brain.script = { "a.txt": "x\n" };
  const turn = e.lobby.say("go", { chat: CHAT });
  await e.brain.hanging.promise; // it wrote, and waits to be stopped
  assert.ok(e.lobby.stop(CHAT));
  await turn.promise.catch(() => {});
  const [c] = e.changes.all();
  assert.equal(c.state, "open"); // no check ran: it does not pass on its own
  assert.match(e.changes.slips()[0].text, /the turn stopped before it was over/);
});

test("test_approving_a_change_closes_it_and_a_second_answer_finds_nothing", async () => {
  const e = chatEnv();
  await e.turn({ "a.txt": "x\n" });
  const [c] = e.changes.all();
  const key = changeKey(c.id);
  assert.deepEqual(e.changes.answer(CHAT, key, true, "looks right"), {
    note: `change #${c.id} approved`,
  });
  const [after] = e.changes.all();
  assert.equal(after.state, "approved");
  assert.equal(after.by, "human");
  assert.equal(after.reason, "looks right");
  assert.notEqual(after.closed_at, null);
  assert.deepEqual(e.human.settled.at(-1), [CHAT, "change", key, true]);
  assert.equal(e.read("a.txt"), "x\n"); // kept
  assert.equal(e.changes.answer(CHAT, key, true, ""), null);
  assert.equal(e.changes.answer(CHAT, key, false, "late"), null);
  await e.turn({ "b.txt": "y\n" }); // the next write opens another change
  assert.equal(e.changes.all().length, 2);
  assert.notEqual(e.changes.all()[1].id, c.id);
});

test("test_rejecting_a_change_puts_the_files_back_and_asks_the_developer_to_redo_it", async () => {
  const e = chatEnv();
  e.put("a.txt", "before\n");
  e.put("c.txt", "mine\n");
  await e.turn({ "a.txt": "after\n", "new.txt": "n\n", "c.txt": "theirs\n" });
  e.put("c.txt", "edited by hand after the turn\n");
  const [c] = e.changes.all();
  const done = e.lobby.answerSlip(CHAT, changeKey(c.id), {
    approved: false,
    reason: "too big",
    scope: "once",
  });
  assert.equal(e.read("a.txt"), "before\n"); // put back
  assert.ok(!existsSync(path.join(e.repo, "new.txt"))); // it did not exist before
  assert.equal(e.read("c.txt"), "edited by hand after the turn\n"); // changed since: not overwritten
  assert.match(
    done ?? "",
    /^change #\d+ rejected: too big; put back: a\.txt, new\.txt; changed since, left as they are: c\.txt$/,
  );
  const [after] = e.changes.all();
  assert.equal(after.state, "rejected");
  assert.equal(after.reason, "too big");
  assert.deepEqual(e.human.settled.at(-1), [CHAT, "change", changeKey(c.id), false]);
  await e.orch.waitIdle(); // the turn it asked for
  const redo = e.brain.asked.at(-1) ?? "";
  assert.match(redo, /sent your change back: too big\./);
  assert.match(redo, /put back as they were before it: a\.txt, new\.txt\./);
  assert.match(redo, /left as they are: c\.txt\./);
  assert.match(redo, /Do it again as they asked\./);
  assert.equal(e.brain.asked.length, 2);
});

test("test_an_open_change_is_back_after_a_restart_with_its_slip_and_its_undo", async () => {
  const e = chatEnv();
  e.put("a.txt", "before\n");
  await e.turn({ "a.txt": "after\n" }, 0.25);
  const [c] = e.changes.all();
  const again = new Changes(e.db, e.state, e.repo, new FakeChatHumans());
  assert.equal(again.slips().length, 1);
  assert.equal(again.slips()[0].key, changeKey(c.id));
  assert.equal(again.asking(CHAT), changeKey(c.id));
  assert.equal(again.all()[0].cost_usd, 0.25);
  const done = again.answer(CHAT, changeKey(c.id), false, "no");
  assert.equal(e.read("a.txt"), "before\n"); // the snapshot outlived the process
  assert.match(done?.note ?? "", /put back: a\.txt/);
  assert.equal(new Changes(e.db, e.state, e.repo, new FakeChatHumans()).slips().length, 0);
});

test("test_the_shared_rule_lets_a_change_pass_only_on_green_checks_the_repo_trusts_or_a_flow_without_a_gate", () => {
  const ok: CheckResult = { name: "t", ok: true, output: "" };
  const base = { changed: true, results: [ok], auto: true, keepsGate: true, held: [] as string[] };
  assert.deepEqual(selfPass(base), { by: "checks", why: "checks passed: t", pass: true });
  assert.equal(selfPass({ ...base, auto: false }).by, null);
  assert.equal(selfPass({ ...base, results: [] }).by, null); // no check ran: nothing proves it
  assert.equal(selfPass({ ...base, changed: false }).by, null);
  assert.equal(selfPass({ ...base, results: [ok, { ...ok, ok: null }] }).by, null);
  assert.equal(selfPass({ ...base, results: [{ ...ok, ok: false }] }).by, null);
  const held = selfPass({ ...base, held: ["touches x"] });
  assert.deepEqual([held.by, held.pass], ["checks", false]); // held: a person looks anyway
  const flow = selfPass({ ...base, auto: false, keepsGate: false });
  assert.deepEqual([flow.by, flow.pass], ["flow", true]);
  assert.equal(
    selfPass({ ...base, auto: false, keepsGate: false, results: [{ ...ok, ok: false }] }).by,
    null,
  );
});

test("test_a_change_cut_off_mid_turn_is_sealed_and_described_when_it_is_loaded_again", async () => {
  const e = chatEnv();
  e.put("a.txt", "before\n");
  e.brain.hang = true;
  e.brain.script = { "a.txt": "after\n", "new.txt": "n\n" };
  const turn = e.lobby.say("go", { chat: CHAT });
  await e.brain.hanging.promise; // it wrote; the server dies here: `end` never runs
  assert.deepEqual(e.changes.all()[0].files, []);
  const human = new FakeChatHumans();
  const again = new Changes(e.db, e.state, e.repo, human);
  const [ask] = again.slips();
  assert.match(ask.text, /^Change #1: 2 files \(\+2 -1\)/);
  assert.deepEqual(again.all()[0].files, [
    { file: "a.txt", removed: 1, added: 1 },
    { file: "new.txt", removed: 0, added: 1 },
  ]);
  assert.deepEqual(human.slips, []); // not before the surfaces listen
  again.resume();
  again.resume(); // once
  assert.deepEqual(human.slips, [[CHAT, "change", changeKey(1)]]);
  const done = again.answer(CHAT, changeKey(1), false, "no");
  assert.match(done?.note ?? "", /put back: a\.txt, new\.txt$/); // not "left as they are"
  assert.equal(e.read("a.txt"), "before\n");
  assert.ok(!existsSync(path.join(e.repo, "new.txt")));
  e.lobby.stop(CHAT);
  await turn.promise.catch(() => {});
});

test("test_a_reload_after_a_finished_turn_does_not_seal_over_a_hand_edit", async () => {
  const e = chatEnv();
  e.put("a.txt", "before\n");
  await e.turn({ "a.txt": "after\n" });
  e.put("a.txt", "edited by hand\n"); // between the slip and the restart
  const again = new Changes(e.db, e.state, e.repo, new FakeChatHumans());
  const done = again.answer(CHAT, changeKey(1), false, "no");
  assert.match(done?.note ?? "", /changed since, left as they are: a\.txt$/);
  assert.equal(e.read("a.txt"), "edited by hand\n");
});

test("test_a_round_that_was_stale_before_a_restart_does_not_let_the_change_pass_after_it", async () => {
  const e = chatEnv(AUTO);
  e.brain.after = { "late.txt": "written after the checks\n" };
  await e.turn({ "a.txt": "x\n" });
  assert.equal(e.changes.all()[0].state, "open"); // the green round is older than late.txt
  const again = new Changes(e.db, e.state, e.repo, new FakeChatHumans());
  again.begin(CHAT); // a turn that writes nothing
  await again.end(CHAT, "done");
  assert.equal(again.all()[0].state, "open");
  assert.equal(again.slips().length, 1);
});

test("test_a_turn_that_writes_nothing_does_not_seal_over_a_hand_edit", async () => {
  const e = chatEnv();
  e.put("a.txt", "before\n");
  await e.turn({ "a.txt": "after\n" });
  e.put("a.txt", "edited by hand\n"); // the slip is up, and the human changes the file
  await e.turn({}, 0, "just a question"); // a turn that writes nothing
  const done = e.changes.answer(CHAT, changeKey(1), false, "no");
  assert.match(done?.note ?? "", /changed since, left as they are: a\.txt$/);
  assert.equal(e.read("a.txt"), "edited by hand\n");
});

test("test_a_humans_answer_to_a_change_reaches_the_memory_with_the_files_the_change_wrote", async () => {
  const told: unknown[][] = [];
  const e = chatEnv("", { chatAnswered: (...args) => void told.push(args) });
  await e.turn({ "a.txt": "x\n", "b.txt": "y\n" });
  const [c] = e.changes.all();
  e.lobby.answerSlip(CHAT, changeKey(c.id), {
    approved: false,
    reason: " too big ",
    scope: "once",
  });
  e.lobby.answerSlip(CHAT, changeKey(c.id), { approved: false, reason: "again", scope: "once" }); // no slip is up: nothing to tell
  assert.deepEqual(told, [[CHAT, c.id, false, "too big", ["a.txt", "b.txt"]]]);
  await e.orch.waitIdle();
  await e.turn({ "c.txt": "z\n" });
  const [, second] = e.changes.all();
  e.lobby.answerSlip(CHAT, changeKey(second.id), { approved: true, reason: "", scope: "once" });
  assert.deepEqual(told.at(-1), [CHAT, second.id, true, "", ["c.txt"]]);
});
