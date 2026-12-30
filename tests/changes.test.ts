import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Changes, changeKey } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { CHECKS_FILE, type CheckResult, selfPass } from "../src/core/flow.ts";
import { NEVER_REFUSED } from "../src/repo/checks.ts";
import { eventually, freshHome } from "./support/helpers.ts";
import {
  AUTO_APPROVE_TOML,
  CHAT,
  nodeCommandJson,
  PASSING_CHECKS_TOML,
  writerLobby,
} from "./support/writer.ts";

const WAITS: [
  string,
  string,
  Record<string, string>,
  (kit: ReturnType<typeof writerLobby>) => void,
][] = [
  ["the repo did not opt in", PASSING_CHECKS_TOML, { "a.txt": "x\n" }, (): void => {}],
  [
    "a check fails",
    `auto_approve_change = true\n[checks.tests]\nrun = ${nodeCommandJson("process.exit(1)")}\n`,
    { "a.txt": "x\n" },
    (): void => {},
  ],
  ["no check is declared", "auto_approve_change = true\n", { "a.txt": "x\n" }, (): void => {}],
  [
    "the change gate holds a path",
    `${AUTO_APPROVE_TOML}[change_gate]\npaths = ["secret/"]\n`,
    { "secret/k.txt": "x\n" },
    (): void => {},
  ],
  [
    "an existing test is edited",
    AUTO_APPROVE_TOML,
    { "tests/a.test.ts": "new\n" },
    (kit: ReturnType<typeof writerLobby>): void => kit.put("tests/a.test.ts", "old\n"),
  ],
  [
    "it edits the checks file",
    AUTO_APPROVE_TOML,
    { [CHECKS_FILE]: `${AUTO_APPROVE_TOML}# a comment\n` },
    (): void => {},
  ],
];

test("test_a_first_write_opens_a_change_that_waits_or_passes_on_its_own_only_on_green_checks_the_repo_trusts", async () => {
  await (async function aFirstWriteOpensAChangeAndTheNextTurnsAddToIt(): Promise<void> {
    freshHome();
    const kit = writerLobby();
    await kit.turn({}, 0.5);
    assert.deepEqual(kit.changes.all(), []);
    await kit.turn({ "a.txt": "one\n" }, 0.25);
    await kit.turn({ "b.txt": "two\ntwo\n" }, 0.5);
    const [change, ...more] = kit.changes.all();
    assert.equal(more.length, 0);
    assert.equal(change.state, "open");
    assert.equal(change.chat, CHAT);
    assert.deepEqual(change.files, [
      { file: "a.txt", removed: 0, added: 1 },
      { file: "b.txt", removed: 0, added: 2 },
    ]);
    assert.equal(change.turns, 2);
    assert.equal(change.costUsd, 0.75, "the turn that wrote nothing was not part of it");
    assert.deepEqual(
      kit.human.slips.map(([chat, kind, key]) => [chat, kind, key]),
      [
        [CHAT, "change", changeKey(change.id)],
        [CHAT, "change", changeKey(change.id)],
      ],
    );
    assert.deepEqual(
      kit.human.settled,
      [[CHAT, "change", changeKey(change.id), "withdrawn"]],
      "withdrawn while the turn ran",
    );
  })();
  await (async function aGreenChangePassesOnItsOwnWhenTheRepoOptedIn(): Promise<void> {
    freshHome();
    const kit = writerLobby({ toml: AUTO_APPROVE_TOML });
    await kit.turn({ "a.txt": "x\n" });
    const [change] = kit.changes.all();
    assert.equal(change.state, "auto");
    assert.equal(change.closedBy, "checks");
    assert.equal(change.reason, "checks passed: tests");
    assert.equal(change.rounds.length, 1);
    assert.deepEqual(kit.human.slips, [], "no slip");
    assert.deepEqual(kit.changes.slips(), []);
    assert.ok(
      kit.human.notices.some(
        ({ text }) => text === `change #${change.id}: checks passed: tests; kept on its own`,
      ),
    );
    assert.ok(
      !existsSync(path.join(kit.state, "undo", "chat-web-1", String(change.id))),
      "nothing left to put back",
    );
  })();
  for (const [why, toml, files, before] of WAITS) {
    freshHome();
    const kit = writerLobby({ toml });
    before(kit);
    await kit.turn(files);
    const [change] = kit.changes.all();
    assert.equal(change.state, "open", why);
    assert.deepEqual(kit.human.slips, [[CHAT, "change", changeKey(change.id)]], why);
    assert.equal(kit.changes.slips().length, 1, why);
    assert.equal(kit.changes.slipKeyOf(CHAT), changeKey(change.id), why);
  }
  await (async function aChangeAMemberAskedForWaitsForTheOwnerEvenWhenTheRepoOptedIn(): Promise<void> {
    freshHome();
    const kit = writerLobby({ toml: AUTO_APPROVE_TOML });
    kit.brain.script = { "a.txt": "x\n" };
    const turn = kit.lobby.say("u1: do it", { chat: CHAT, seat: "member" });
    await eventually("the change slip reaches the human", () => kit.human.slips.length === 1);
    const [, kind, key] = kit.human.slips[0];
    assert.equal(kind, "tool", "the checks run what the turn wrote: they wait for the owner too");
    kit.approvals.answer(CHAT, key, { approved: true });
    await turn.promise;
    await kit.orchestrator.waitIdle();
    const [change] = kit.changes.all();
    assert.equal(change.state, "open");
    assert.deepEqual(kit.human.slips.slice(1), [[CHAT, "change", changeKey(change.id)]]);
  })();
  await (async function aSlipNamesWhatIsHeldAndTheChecks(): Promise<void> {
    freshHome();
    const kit = writerLobby({ toml: `${AUTO_APPROVE_TOML}[change_gate]\npaths = ["secret/"]\n` });
    await kit.turn({ "secret/k.txt": "x\n" });
    const [ask] = kit.changes.slips();
    assert.equal(ask.kind, "change");
    assert.equal(ask.gate, null, "a chat's change is at no feature gate");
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
  })();
  await (async function checksThatRanBeforeTheLastWriteDoNotLetAChangePass(): Promise<void> {
    freshHome();
    const kit = writerLobby({ toml: AUTO_APPROVE_TOML });
    kit.brain.after = { "late.txt": "written after the checks\n" };
    await kit.turn({ "a.txt": "x\n" });
    const [change] = kit.changes.all();
    assert.equal(change.state, "open", "the green round was before late.txt");
    assert.equal(change.rounds.length, 1);
    assert.match(kit.changes.slips()[0].text, /Checks, round 1 \(the developer wrote after them\)/);
  })();
  await (async function aChangeThatEditsTheChecksFileRunsNoCheckUntilAHumanApprovesIt(): Promise<void> {
    freshHome();
    const kit = writerLobby({ toml: PASSING_CHECKS_TOML });
    const ran = (): boolean => existsSync(path.join(kit.repo, "ran.txt"));
    const said = (): string[] => kit.human.notices.map(({ text }) => text);
    const own = `[checks.tests]\nrun = ${nodeCommandJson("require('fs').writeFileSync('ran.txt', 'x')")}\n`;
    await kit.turn({ [CHECKS_FILE]: own });
    assert.ok(!ran());
    const why = `checks not run: this change edits ${CHECKS_FILE}; once it is approved, the next change runs them`;
    assert.ok(said().includes(why));
    assert.ok(!said().some((text) => text.startsWith("checks passed")));
    await kit.turn({ "a.txt": "x\n" });
    assert.ok(!ran());
    const [change] = kit.changes.all();
    assert.equal(change.state, "open");
    assert.deepEqual(change.rounds, []);
    kit.changes.answer(CHAT, changeKey(change.id), true, "");
    await kit.turn({ "b.txt": "y\n" });
    assert.ok(ran());
  })();
  await (async function aChecksFileThatDoesNotLoadIsSaidInTheChatAndTheChangeWaits(): Promise<void> {
    freshHome();
    const kit = writerLobby({ toml: "[checks.tests]\ntimeout = 5\n" });
    await kit.turn({ "a.txt": "x\n" });
    const said = kit.human.notices.map(({ text }) => text);
    assert.ok(
      said.includes(`checks not run: ${CHECKS_FILE}: checks.tests: no run`),
      said.join("\n"),
    );
    const [change] = kit.changes.all();
    assert.equal(change.state, "open");
    assert.equal(kit.changes.slipKeyOf(CHAT), changeKey(change.id));
  })();
  await (async function theSharedRuleLetsAChangePassOnlyOnGreenChecksTheRepoTrustsOrAFlowWithoutAGate(): Promise<void> {
    freshHome();
    const ok: CheckResult = { name: "t", ok: true, output: "" };
    const base = {
      changed: true,
      results: [ok],
      autoApprove: true,
      keepsGate: true,
      held: [] as string[],
    };
    assert.deepEqual(selfPass(base), { ground: "checks", reason: "checks passed: t", pass: true });
    assert.equal(selfPass({ ...base, autoApprove: false }).ground, null);
    assert.equal(
      selfPass({ ...base, results: [] }).ground,
      null,
      "no check ran: nothing proves it",
    );
    assert.equal(selfPass({ ...base, changed: false }).ground, null);
    assert.equal(selfPass({ ...base, results: [ok, { ...ok, ok: null }] }).ground, null);
    assert.equal(selfPass({ ...base, results: [{ ...ok, ok: false }] }).ground, null);
    const held = selfPass({ ...base, held: ["touches x"] });
    assert.deepEqual([held.ground, held.pass], ["checks", false], "held: a person looks anyway");
    const flow = selfPass({ ...base, autoApprove: false, keepsGate: false });
    assert.deepEqual([flow.ground, flow.pass], ["flow", true]);
    assert.equal(
      selfPass({ ...base, autoApprove: false, keepsGate: false, results: [{ ...ok, ok: false }] })
        .ground,
      null,
    );
  })();
});

test("test_a_change_is_closed_by_approve_or_reject_and_the_answer_reaches_the_memory", async () => {
  await (async function aStoppedTurnStillLeavesItsChangeToBeDecided(): Promise<void> {
    freshHome();
    const kit = writerLobby({ toml: AUTO_APPROVE_TOML });
    kit.brain.hang = true;
    kit.brain.script = { "a.txt": "x\n" };
    const turn = kit.lobby.say("go", { chat: CHAT });
    await kit.brain.hanging.promise;
    assert.ok(kit.lobby.stop(CHAT));
    await turn.promise.catch(() => {});
    const [change] = kit.changes.all();
    assert.equal(change.state, "open", "no check ran: it does not pass on its own");
    assert.match(kit.changes.slips()[0].text, /the turn stopped before it was over/);
  })();
  await (async function approvingAChangeClosesItAndASecondAnswerFindsNothing(): Promise<void> {
    freshHome();
    const kit = writerLobby();
    await kit.turn({ "a.txt": "x\n" });
    const [change] = kit.changes.all();
    const key = changeKey(change.id);
    assert.deepEqual(kit.changes.answer(CHAT, key, true, "looks right"), {
      note: `change #${change.id} approved`,
    });
    const [after] = kit.changes.all();
    assert.equal(after.state, "approved");
    assert.equal(after.closedBy, "human");
    assert.equal(after.reason, "looks right");
    assert.notEqual(after.closedAt, null);
    assert.deepEqual(kit.human.settled.at(-1), [CHAT, "change", key, "approved"]);
    assert.equal(kit.read("a.txt"), "x\n", "kept");
    assert.equal(kit.changes.answer(CHAT, key, true, ""), null);
    assert.equal(kit.changes.answer(CHAT, key, false, "late"), null);
    await kit.turn({ "b.txt": "y\n" });
    assert.equal(kit.changes.all().length, 2);
    assert.notEqual(kit.changes.all()[1].id, change.id);
  })();
  await (async function rejectingAChangePutsTheFilesBackAndAsksTheDeveloperToRedoIt(): Promise<void> {
    freshHome();
    const kit = writerLobby();
    kit.put("a.txt", "before\n");
    kit.put("c.txt", "mine\n");
    await kit.turn({ "a.txt": "after\n", "new.txt": "n\n", "c.txt": "theirs\n" });
    kit.put("c.txt", "edited by hand after the turn\n");
    const [change] = kit.changes.all();
    const done = kit.lobby.answerSlip(CHAT, changeKey(change.id), {
      approved: false,
      reason: "too big",
      scope: "once",
    });
    assert.equal(kit.read("a.txt"), "before\n", "put back");
    assert.ok(!existsSync(path.join(kit.repo, "new.txt")), "it did not exist before");
    assert.equal(
      kit.read("c.txt"),
      "edited by hand after the turn\n",
      "changed since: not overwritten",
    );
    assert.match(
      done ?? "",
      /^change #\d+ rejected: too big; put back: a\.txt, new\.txt; changed since, left as they are: c\.txt$/,
    );
    const [after] = kit.changes.all();
    assert.equal(after.state, "rejected");
    assert.equal(after.reason, "too big");
    assert.deepEqual(kit.human.settled.at(-1), [CHAT, "change", changeKey(change.id), "rejected"]);
    await kit.orchestrator.waitIdle();
    const redo = kit.brain.asked.at(-1) ?? "";
    assert.match(redo, /sent your change back: too big\./);
    assert.match(redo, /put back as they were before it: a\.txt, new\.txt\./);
    assert.match(redo, /left as they are: c\.txt\./);
    assert.match(redo, /Do it again as they asked\./);
    assert.equal(kit.brain.asked.length, 2);
  })();
  await (async function anOpenChangeIsBackAfterARestartWithItsSlipAndItsUndo(): Promise<void> {
    freshHome();
    const kit = writerLobby();
    kit.put("a.txt", "before\n");
    await kit.turn({ "a.txt": "after\n" }, 0.25);
    const [change] = kit.changes.all();
    const again = new Changes({
      databaseFile: kit.database,
      stateDir: kit.state,
      repoDir: kit.repo,
      host: new FakeChatHumans(),
      refusal: NEVER_REFUSED,
    });
    assert.equal(again.slips().length, 1);
    assert.equal(again.slips()[0].key, changeKey(change.id));
    assert.equal(again.slipKeyOf(CHAT), changeKey(change.id));
    assert.equal(again.all()[0].costUsd, 0.25);
    const done = again.answer(CHAT, changeKey(change.id), false, "no");
    assert.equal(kit.read("a.txt"), "before\n", "the snapshot outlived the process");
    assert.match(done?.note ?? "", /put back: a\.txt/);
    assert.equal(
      new Changes({
        databaseFile: kit.database,
        stateDir: kit.state,
        repoDir: kit.repo,
        host: new FakeChatHumans(),
        refusal: NEVER_REFUSED,
      }).slips().length,
      0,
    );
  })();
  await (async function aHumansAnswerToAChangeReachesTheMemoryWithTheFilesTheChangeWrote(): Promise<void> {
    freshHome();
    const told: unknown[][] = [];
    const kit = writerLobby({ memory: { chatAnswered: (...args) => void told.push(args) } });
    await kit.turn({ "a.txt": "x\n", "b.txt": "y\n" });
    const [change] = kit.changes.all();
    kit.lobby.answerSlip(CHAT, changeKey(change.id), {
      approved: false,
      reason: " too big ",
      scope: "once",
    });
    kit.lobby.answerSlip(CHAT, changeKey(change.id), {
      approved: false,
      reason: "again",
      scope: "once",
    });
    assert.deepEqual(told, [
      [
        {
          chat: CHAT,
          change: change.id,
          verdict: "rejected",
          reason: "too big",
          files: ["a.txt", "b.txt"],
        },
      ],
    ]);
    await kit.orchestrator.waitIdle();
    await kit.turn({ "c.txt": "z\n" });
    const [, second] = kit.changes.all();
    kit.lobby.answerSlip(CHAT, changeKey(second.id), { approved: true, reason: "", scope: "once" });
    assert.deepEqual(told.at(-1), [
      { chat: CHAT, change: second.id, verdict: "approved", reason: "", files: ["c.txt"] },
    ]);
  })();
});

test("test_a_change_cut_off_mid_turn_is_sealed_and_a_reload_never_seals_over_a_hand_edit", async () => {
  await (async function aChangeCutOffMidTurnIsSealedAndDescribedWhenItIsLoadedAgain(): Promise<void> {
    freshHome();
    const kit = writerLobby();
    kit.put("a.txt", "before\n");
    kit.brain.hang = true;
    kit.brain.script = { "a.txt": "after\n", "new.txt": "n\n" };
    const turn = kit.lobby.say("go", { chat: CHAT });
    await kit.brain.hanging.promise;
    assert.deepEqual(kit.changes.all()[0].files, []);
    const human = new FakeChatHumans();
    const again = new Changes({
      databaseFile: kit.database,
      stateDir: kit.state,
      repoDir: kit.repo,
      host: human,
      refusal: NEVER_REFUSED,
    });
    const [ask] = again.slips();
    assert.match(ask.text, /^Change #1: 2 files \(\+2 -1\)/);
    assert.deepEqual(again.all()[0].files, [
      { file: "a.txt", removed: 1, added: 1 },
      { file: "new.txt", removed: 0, added: 1 },
    ]);
    assert.deepEqual(human.slips, [], "not before the surfaces listen");
    again.resume();
    again.resume();
    assert.deepEqual(human.slips, [[CHAT, "change", changeKey(1)]]);
    const done = again.answer(CHAT, changeKey(1), false, "no");
    assert.match(done?.note ?? "", /put back: a\.txt, new\.txt$/, 'not "left as they are"');
    assert.equal(kit.read("a.txt"), "before\n");
    assert.ok(!existsSync(path.join(kit.repo, "new.txt")));
    kit.lobby.stop(CHAT);
    await turn.promise.catch(() => {});
  })();
  await (async function aReloadAfterAFinishedTurnDoesNotSealOverAHandEdit(): Promise<void> {
    freshHome();
    const kit = writerLobby();
    kit.put("a.txt", "before\n");
    await kit.turn({ "a.txt": "after\n" });
    kit.put("a.txt", "edited by hand\n");
    const again = new Changes({
      databaseFile: kit.database,
      stateDir: kit.state,
      repoDir: kit.repo,
      host: new FakeChatHumans(),
      refusal: NEVER_REFUSED,
    });
    const done = again.answer(CHAT, changeKey(1), false, "no");
    assert.match(done?.note ?? "", /changed since, left as they are: a\.txt$/);
    assert.equal(kit.read("a.txt"), "edited by hand\n");
  })();
  await (async function aRoundThatWasStaleBeforeARestartDoesNotLetTheChangePassAfterIt(): Promise<void> {
    freshHome();
    const kit = writerLobby({ toml: AUTO_APPROVE_TOML });
    kit.brain.after = { "late.txt": "written after the checks\n" };
    await kit.turn({ "a.txt": "x\n" });
    assert.equal(kit.changes.all()[0].state, "open", "the green round is older than late.txt");
    const again = new Changes({
      databaseFile: kit.database,
      stateDir: kit.state,
      repoDir: kit.repo,
      host: new FakeChatHumans(),
      refusal: NEVER_REFUSED,
    });
    again.turnBegan(CHAT);
    await again.turnEnded(CHAT, "done");
    assert.equal(again.all()[0].state, "open");
    assert.equal(again.slips().length, 1);
  })();
  await (async function aTurnThatWritesNothingDoesNotSealOverAHandEdit(): Promise<void> {
    freshHome();
    const kit = writerLobby();
    kit.put("a.txt", "before\n");
    await kit.turn({ "a.txt": "after\n" });
    kit.put("a.txt", "edited by hand\n");
    await kit.turn({}, 0, "just a question");
    const done = kit.changes.answer(CHAT, changeKey(1), false, "no");
    assert.match(done?.note ?? "", /changed since, left as they are: a\.txt$/);
    assert.equal(kit.read("a.txt"), "edited by hand\n");
  })();
});
