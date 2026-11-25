import assert from "node:assert/strict";
import { test } from "node:test";
import type { BotStatus, FeatureSummary, SlipMsg } from "../src/wire.ts";
import {
  ack,
  type BellRow,
  type BellTab,
  bellRows,
  type Note,
  readAcked,
  runLive,
  subagentState,
} from "../web/src/feed.ts";
import type { Trace } from "../web/src/types.ts";

const trace = (kind: Trace["kind"], extra: Partial<Trace> = {}): Trace =>
  ({ type: "trace", channel: "", role: "software-engineer", kind, text: "", ...extra }) as Trace;
const task = (status: string) => trace("task", { call: "c", input: { status } });
const result = (async?: boolean) => trace("tool_result", { call: "c", input: { async } });

test("test_subagent_state_is_running_done_failed_or_stopped_for_the_card_the_dag_and_the_office", () => {
  const table: [string, Trace | undefined, Trace | undefined, string][] = [
    ["nothing yet", undefined, undefined, "running"],
    ["progress line", task("running"), undefined, "running"],
    ["completed", task("completed"), undefined, "done"],
    ["failed", task("failed"), undefined, "failed"],
    ["killed", task("killed"), undefined, "stopped"],
    ["stopped", task("stopped"), undefined, "stopped"],
    // a result alone ends a foreground agent, without error
    ["result only", undefined, result(), "done"],
    // the CLI's last progress line says `running`, then the call returns: done, not "✗ running"
    ["running then result", task("running"), result(false), "done"],
    // a background agent's ack is not the end; a terminal task is
    ["ack only", task("running"), result(true), "running"],
    ["ack then failed", task("failed"), result(true), "failed"],
    ["ack then completed", task("completed"), result(true), "done"],
    // an inherited name is no status
    ["inherited name", task("constructor"), undefined, "running"],
  ];
  for (const [name, t, r, want] of table) assert.equal(subagentState(t, r), want, name);
});

const feature = (id: string, extra: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id,
  title: "",
  state: "executing",
  halted: "",
  waiting: null,
  chat: null,
  cost_usd: 0,
  fix_round: 0,
  model: "",
  effort: "",
  tasks: [],
  sessions: {},
  ...extra,
});
/** The slip of a feature waiting at a gate, as the server lists it. */
const waiting = (channel: string, gate: string, task_id: string | null): SlipMsg => ({
  type: "ask",
  kind: "gate",
  key: `gate:${gate}:${task_id ?? ""}`,
  channel,
  gate,
  text: "",
  task_id,
});
const note = (id: number, at: number, text = `note ${id}`): Note => ({
  id,
  channel: "web:inbox",
  text,
  at,
});
const bot = (requests: BotStatus["requests"]): BotStatus => ({
  app: "telegram",
  label: "Telegram",
  connected: true,
  name: "",
  link: "",
  on: true,
  reports: false,
  error: "",
  allow: [],
  requests,
});
/** [key, fresh] of each row of a tab. */
const keys = (rows: Record<BellTab, BellRow[]>, tab: BellTab) =>
  rows[tab].map((r) => [r.key, r.fresh]);

test("test_bell_rows_sort_gates_requests_stopped_features_and_notes_into_tabs", () => {
  const features = [
    feature("g1", { waiting: { gate: "plan", task_id: null }, title: "A plan", chat: "web:c1" }),
    feature("h1", { state: "halted", halted: "quota", title: "Stuck", chat: "web:c2" }),
    feature("h2", { state: "halted", halted: "tests", chat: null }),
    feature("d1", { state: "deployed", title: "Shipped", cost_usd: 1.234, chat: "web:c3" }),
  ];
  const notes = [note(1, 100), note(2, 200, "Digest\n • 3 mails"), note(3, 300)];
  const conns = { telegram: bot([{ id: "7", name: "Eve", text: "hi", at: 50 }]) };
  const slips = [waiting("g1", "plan", null)];
  const rows = bellRows({ features, slips, notes, conns, seen: 150, acked: ["h2"] });
  // needs you: the gate, the stranger, the stopped feature not opened yet
  assert.deepEqual(keys(rows, "need"), [
    ["g1|gate:plan:", true],
    ["r:telegram:7", true],
    ["h1", true],
  ]);
  // for your info: the notes newer than `seen`, newest first
  assert.deepEqual(keys(rows, "info"), [
    ["n3", true],
    ["n2", true],
  ]);
  // done: the notes already read, the stopped feature opened once, the deployed one
  assert.deepEqual(keys(rows, "done"), [
    ["n1", false],
    ["h2", false],
    ["d1", false],
  ]);
  // what each row says and opens
  const [gate, request, stopped] = rows.need;
  assert.deepEqual(
    [gate.head, gate.sub, gate.when, gate.open],
    ["Plan ready", "A plan · g1", "gate", { kind: "slip", id: "g1|gate:plan:", chat: "web:c1" }],
  );
  assert.deepEqual(
    [request.head, request.sub, request.when, request.open],
    ["Eve wants to chat on Telegram", "hi", 50, { kind: "connections" }],
  );
  assert.deepEqual(
    [stopped.head, stopped.sub, stopped.when, stopped.open],
    ["Stopped: quota", "Stuck · h1", "stopped", { kind: "chat", chat: "web:c2", ack: "h1" }],
  );
  const digest = rows.info[1];
  assert.deepEqual(
    [digest.head, digest.sub, digest.when, digest.open],
    ["Digest", "3 mails", 200, { kind: "chat", chat: "web:inbox" }],
  );
  const shipped = rows.done[2];
  assert.deepEqual(
    [shipped.head, shipped.sub, shipped.when, shipped.open],
    ["Deployed: Shipped", "feature d1 · $1.23", "done", { kind: "chat", chat: "web:c3" }],
  );
});

test("test_bell_rows_show_a_gate_name_with_its_task_and_nothing_when_all_is_quiet", () => {
  const rows = bellRows({
    features: [feature("f", { title: "T", waiting: { gate: "change", task_id: "t1" } })],
    slips: [waiting("f", "change", "t1")],
    notes: [],
    conns: null,
    seen: 0,
    acked: [],
  });
  assert.equal(rows.need[0].sub, "T · f · t1");
  const quiet = bellRows({
    features: [],
    slips: [],
    notes: [],
    conns: null,
    seen: 0,
    acked: [],
  });
  assert.deepEqual(quiet, { need: [], info: [], done: [] });
});

test("test_bell_done_tab_keeps_the_eight_newest_read_notes_and_deployed_features", () => {
  const notes = Array.from({ length: 12 }, (_, i) => note(i + 1, i + 1));
  const features = Array.from({ length: 12 }, (_, i) =>
    feature(`d${i + 1}`, { state: "deployed", title: `T${i + 1}` }),
  );
  const done = bellRows({ features, slips: [], notes, conns: null, seen: 100, acked: [] }).done;
  assert.deepEqual(
    done.map((r) => r.key),
    [
      ...Array.from({ length: 8 }, (_, i) => `n${12 - i}`),
      ...Array.from({ length: 8 }, (_, i) => `d${12 - i}`),
    ],
  );
});

test("test_read_acked_takes_only_a_list_of_strings_and_keeps_the_newest_hundred", () => {
  assert.deepEqual(readAcked(null), []);
  assert.deepEqual(readAcked("not json"), []);
  assert.deepEqual(readAcked('{"a":1}'), []);
  assert.deepEqual(readAcked("null"), []);
  assert.deepEqual(readAcked('["a",1,null,"b"]'), ["a", "b"]);
  const many = JSON.stringify(Array.from({ length: 250 }, (_, i) => `f${i}`));
  const kept = readAcked(many);
  assert.equal(kept.length, 100);
  assert.equal(kept[0], "f150");
  assert.equal(kept.at(-1), "f249");
});

test("test_ack_adds_an_id_as_the_newest_once_and_never_grows_past_the_cap", () => {
  assert.deepEqual(ack(["a", "b"], "c"), ["a", "b", "c"]);
  assert.deepEqual(ack(["a", "b", "c"], "a"), ["b", "c", "a"]);
  const full = Array.from({ length: 100 }, (_, i) => `f${i}`);
  const next = ack(full, "new");
  assert.equal(next.length, 100);
  assert.equal(next[0], "f1");
  assert.equal(next.at(-1), "new");
});

test("test_a_declined_feature_is_over_but_no_failure_so_the_bell_does_not_list_it", () => {
  const features = [feature("n1", { state: "declined", halted: "not now", title: "No" })];
  const rows = bellRows({ features, slips: [], notes: [], conns: null, seen: 0, acked: [] });
  assert.deepEqual(rows, { need: [], info: [], done: [] });
  const run = { key: "k", fid: "n1", role: "qa", rows: [], at: 0, live: false, done: false };
  assert.equal(runLive(run, features[0]), false);
});
