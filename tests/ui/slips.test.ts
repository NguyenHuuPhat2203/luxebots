import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ChangeData,
  ChannelMessage,
  FeatureSummary,
  SlipMessage,
  ToolData,
} from "../../src/core/wire.ts";
import { applyBatch, bellRows } from "../../ui/src/feed.ts";
import {
  answerBody,
  applySlips,
  changeOf,
  checksNote,
  choices,
  criteriaOf,
  fetchSlips,
  frontOf,
  headFeature,
  keepFront,
  oneLine,
  planOf,
  reasonHint,
  reasonRequired,
  shown,
  slipId,
  slipRole,
  slipSays,
  slipTitle,
  takesFocus,
  toolOf,
  touchesSlips,
} from "../../ui/src/slips.ts";

const gate = (channel: string, name: string, task: string | null = null): SlipMessage => ({
  type: "ask",
  kind: "gate",
  key: `gate:${name}:${task ?? ""}`,
  channel,
  gate: name,
  taskId: task,
  text: `the ${name}`,
});
const tool = (chat: string, key: string, data: Partial<ToolData> = {}): SlipMessage => ({
  type: "ask",
  kind: "tool",
  key,
  channel: chat,
  gate: null,
  taskId: null,
  text: "Allow Bash?\nnpm test",
  data: { tool: "Bash", tier: "exec", detail: "npm test", ...data },
});
const change = (chat: string, id: number, data: Partial<ChangeData> = {}): SlipMessage => ({
  type: "ask",
  kind: "change",
  key: `change:${id}`,
  channel: chat,
  gate: null,
  taskId: null,
  text: `Change #${id}: 1 file (+2 -1), 1 turn`,
  data: {
    id,
    files: [{ file: "a.ts", added: 2, removed: 1 }],
    held: [],
    hints: [],
    checks: [{ name: "tests", ok: true }],
    rounds: 1,
    turns: 1,
    ...data,
  },
});
const decision = (a: SlipMessage, approved = true): ChannelMessage => ({
  type: "decision",
  kind: a.kind,
  key: a.key,
  channel: a.channel,
  gate: a.gate,
  taskId: a.taskId,
  approved,
});
const feature = (id: string, extra: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id,
  title: "",
  state: "spec",
  halted: "",
  waiting: null,
  chat: null,
  costUsd: 0,
  fixRound: 0,
  model: "",
  effort: "",
  urgent: false,
  tasks: [],
  sessions: {},
  branch: null,
  pr: null,
  ...extra,
});
const ids = (list: readonly SlipMessage[]) => list.map(slipId);

test("test_the_slip_list_follows_asks_decisions_resets_and_the_servers_list", async () => {
  // an ask puts a slip up where its key stood and a decision takes down that key only
  {
    const t1 = tool("web:a", "tool:1");
    const t2 = tool("web:a", "tool:2");
    const other = tool("web:b", "tool:1"); // the same key in another channel is another slip
    let list = applySlips([], [t1, other, t2]);
    assert.deepEqual(ids(list), ["web:a|tool:1", "web:b|tool:1", "web:a|tool:2"]);
    const newer = { ...t1, text: "again" };
    list = applySlips(list, [newer]);
    assert.deepEqual(ids(list), ["web:a|tool:1", "web:b|tool:1", "web:a|tool:2"]);
    assert.equal(list[0].text, "again");
    list = applySlips(list, [decision(t1)]);
    assert.deepEqual(ids(list), ["web:b|tool:1", "web:a|tool:2"]);
    list = applySlips(list, [decision(t1)]); // a second decision for a slip that is gone does nothing
    assert.deepEqual(ids(list), ["web:b|tool:1", "web:a|tool:2"]);
  }
  // a reset takes down every slip of its channel
  {
    const list = applySlips(
      [tool("web:a", "tool:1"), change("web:a", 1), gate("F", "plan")],
      [{ type: "reset", channel: "web:a" }],
    );
    assert.deepEqual(ids(list), ["F|gate:plan:"]);
  }
  // only a message about slips makes the page ask the server for them again
  {
    const trace: ChannelMessage = {
      type: "trace",
      channel: "web:a",
      role: "software-engineer",
      kind: "text",
      text: "x",
    };
    assert.equal(touchesSlips([trace]), false);
    assert.equal(touchesSlips([trace, tool("web:a", "tool:1")]), true);
    assert.equal(touchesSlips([decision(tool("web:a", "tool:1"))]), true);
    assert.equal(
      touchesSlips([{ type: "state", channel: "F", state: "halted", costUsd: 0, chat: null }]),
      true,
    ); // a halted feature loses its gates with no decision
  }
  // the list comes from get api slips and a failed request gives none
  {
    const urls: string[] = [];
    const get = (body: unknown, status = 200) =>
      (async (url: string | URL | Request) => {
        urls.push(String(url));
        return new Response(JSON.stringify(body), { status });
      }) as typeof fetch;
    const a = tool("web:a", "tool:1");
    assert.deepEqual(await fetchSlips(get({ slips: [a] })), [a]);
    assert.deepEqual(urls, ["/api/slips"]);
    assert.equal(await fetchSlips(get({ error: "no" }, 500)), null);
    assert.equal(await fetchSlips(get({})), null);
  }
  // edges: nothing in, nothing out; a decision, a reset or a state for a list that is empty; other lines change nothing
  assert.deepEqual(applySlips([], []), []);
  assert.deepEqual(applySlips([], [decision(tool("web:a", "tool:1"))]), []);
  assert.deepEqual(applySlips([], [{ type: "reset", channel: "web:a" }]), []);
  const held = [tool("web:a", "tool:1")];
  assert.deepEqual(applySlips(held, [{ type: "human", channel: "web:a", text: "hi" }]), held);
  // a decision for a slip another channel holds under the same key takes nothing down
  assert.deepEqual(applySlips(held, [decision(tool("web:b", "tool:1"))]), held);
  assert.notEqual(applySlips(held, []), held); // a new list, the old one is never changed
  assert.deepEqual(applySlips(held, []), held);
  assert.equal(touchesSlips([]), false);
  assert.equal(touchesSlips([{ type: "reset", channel: "web:a" }]), true);
  assert.equal(
    await fetchSlips((async () => new Response('{"slips":"no"}')) as typeof fetch),
    null,
  );
  assert.equal(
    await fetchSlips((async () => {
      throw new TypeError("down");
    }) as typeof fetch),
    null,
  );
});

test("test_the_slip_in_front_is_the_open_chats_tool_call_then_the_bells_pick_and_a_card_being_answered_keeps_the_dock", () => {
  // the open chat shows its tool calls then its change then its features gates and not another chats slips
  {
    const list = [
      gate("F", "plan"),
      change("web:a", 1),
      tool("web:b", "tool:9"),
      tool("web:a", "tool:1"),
      change("web:b", 2),
      gate("G", "spec"),
    ];
    const features = [feature("F", { chat: "web:a" }), feature("G")];
    assert.deepEqual(ids(shown(list, "web:a", features)), [
      "web:a|tool:1",
      "web:a|change:1",
      "F|gate:plan:",
      "G|gate:spec:",
    ]);
    assert.deepEqual(ids(shown(list, "web:c", features)), ["G|gate:spec:"]); // no chat owns G: it shows whichever is open
  }
  // a tool call of the open chat is in front of the slip the bell opened else the bell pick or the first
  {
    const list = shown(
      [gate("F", "plan"), tool("web:a", "tool:1"), gate("G", "spec")],
      "web:a",
      [],
    );
    assert.equal(frontOf(list, "")?.key, "tool:1");
    assert.equal(frontOf(list, "G|gate:spec:")?.key, "tool:1"); // a stale pick never hides a waiting call
    assert.equal(frontOf(list, "gone|x")?.key, "tool:1");
    assert.equal(frontOf([], "G|gate:spec:"), undefined);
    const calls = shown([tool("web:a", "tool:1"), tool("web:a", "tool:2")], "web:a", []);
    assert.equal(frontOf(calls, "web:a|tool:2")?.key, "tool:2"); // a call the bell picked among several
    const gates = shown([gate("F", "plan"), gate("G", "spec")], "web:a", []);
    assert.equal(frontOf(gates, "G|gate:spec:")?.channel, "G"); // no call waits: the bell's pick comes first
    assert.equal(frontOf(gates, "")?.channel, "F");
  }
  // a card being answered keeps the dock when a tool call comes up and the call takes it once the card is done
  {
    const gateCard = gate("F", "plan");
    const before = shown([gateCard], "web:a", []);
    assert.equal(frontOf(before, "", "F|gate:plan:")?.channel, "F");
    // a tool call comes up while the human types the reject reason: the card stays, its text and focus with it
    const list = shown([gateCard, tool("web:a", "tool:1")], "web:a", []);
    assert.equal(frontOf(list, "", "F|gate:plan:")?.kind, "gate");
    assert.equal(frontOf(list, "G|x", "F|gate:plan:")?.kind, "gate");
    // not answering any more, or that card is gone from the list: the call takes the dock
    assert.equal(frontOf(list, "", "")?.kind, "tool");
    assert.equal(frontOf(list, "", "gone|x")?.kind, "tool");
    assert.equal(
      frontOf(shown([tool("web:a", "tool:1")], "web:a", []), "", "F|gate:plan:")?.kind,
      "tool",
    );
  }
  // the bells pick is dropped once its slip is gone and a tool call takes no focus
  {
    const asks = [gate("F", "plan"), tool("web:a", "tool:1")];
    assert.equal(keepFront(asks, "F|gate:plan:"), "F|gate:plan:");
    assert.equal(keepFront(asks.slice(1), "F|gate:plan:"), ""); // answered
    assert.equal(keepFront(asks, ""), "");
    assert.equal(takesFocus("gate", false), true);
    assert.equal(takesFocus("change", false), true);
    assert.equal(takesFocus("tool", false), false); // the composer's keys answer it
    assert.equal(takesFocus("gate", true), false); // the human is typing
  }
  // edges: no slips, the same slip many times over, and every gate in its place after the change and the calls
  assert.deepEqual(shown([], "web:a", []), []);
  assert.equal(frontOf([], ""), undefined);
  assert.equal(frontOf([], "", "x|y"), undefined);
  const all = shown(
    [gate("F", "spec"), change("web:a", 2), tool("web:a", "t2"), tool("web:a", "t1")],
    "web:a",
    [],
  );
  assert.deepEqual(ids(all), ["web:a|t2", "web:a|t1", "web:a|change:2", "F|gate:spec:"]); // the order the server gave among calls
  assert.equal(takesFocus("tool", true), false);
  assert.equal(takesFocus("change", true), false);
});

test("test_a_slip_is_titled_offers_its_choices_and_answers_by_its_kind", () => {
  assert.equal(slipTitle(gate("F", "plan")), "The plan is ready for you");
  assert.equal(slipTitle(gate("F", "weird")), "Your decision is needed");
  assert.equal(slipTitle(change("web:a", 1)), "The change is ready for you");
  assert.equal(slipTitle(tool("web:a", "tool:1")), "Allow this step?");
  assert.match(slipSays(tool("web:a", "tool:1")), /Allow this step\? - A Bash call is waiting/);
  assert.match(slipSays(change("web:a", 1)), /The change is ready for you - Changes are waiting/);
  assert.equal(
    slipSays(gate("F", "plan"), "Login"),
    "The plan is ready for you - Login: the plan gate is waiting for you",
  );
  assert.deepEqual(choices(tool("web:a", "tool:1")), [
    { label: "Approve", approve: true },
    { label: "Approve Bash for this chat", approve: true, scope: "chat" },
    { label: "Deny", approve: false },
  ]);
  assert.deepEqual(
    choices(change("web:a", 1)).map((c) => c.label),
    ["Approve", "Ask for changes"],
  );
  // a change in a copy is kept by saying where it goes: what is offered depends on its git host, its request and a clash
  const copy = { branch: "luxebots/t", dir: "/c", pr: null, host: false, clash: [] as string[] };
  const PR = { ref: "#12", url: "https://github.com/a/b/pull/12" };
  for (const [over, want] of [
    [{}, ["Bring into my folder"]],
    [{ host: true }, ["Bring into my folder", "Create pull request"]],
    [{ pr: PR }, ["Bring into my folder", "Push to #12"]],
    [{ clash: ["a.ts"] }, ["Let the agent combine them", "Bring into my folder"]],
  ] as const) {
    const slip = change("web:a", 1);
    const inCopy = { ...slip, data: { ...slip.data, copy: { ...copy, ...over } } };
    assert.deepEqual(
      choices(inCopy).map((c) => c.label),
      [...want, "Ask for changes"],
    );
    assert.equal(
      answerBody(inCopy, { approved: true, reason: "", ...choices(inCopy)[1] }).to,
      choices(inCopy)[1].to,
    );
  }
  assert.deepEqual(
    choices(gate("F", "plan"), true).map((c) => c.label),
    ["Approve edited", "Ask for changes"],
  );
  assert.equal(reasonRequired(tool("web:a", "tool:1")), false);
  assert.equal(reasonRequired(change("web:a", 1)), true);
  assert.equal(reasonRequired(gate("F", "plan")), true);
  // an answer goes to the channel and key of its slip
  {
    assert.deepEqual(answerBody(change("web:a", 3), { approved: false, reason: "smaller" }), {
      channel: "web:a",
      key: "change:3",
      approved: false,
      reason: "smaller",
      output: undefined,
      scope: undefined,
      to: undefined,
    });
    const t = answerBody(tool("web:a", "tool:1"), { approved: true, reason: "", scope: "chat" });
    assert.equal(t.scope, "chat");
    assert.equal(t.reason, undefined); // an empty reason is not sent
    const g = answerBody(gate("F", "plan"), { approved: true, reason: "", output: { tasks: [] } });
    assert.deepEqual([g.channel, g.key, g.output], ["F", "gate:plan:", { tasks: [] }]);
  }
  assert.equal(toolOf(tool("web:a", "tool:1"))?.tool, "Bash");
  assert.equal(toolOf(change("web:a", 1)), null);
  assert.equal(changeOf(change("web:a", 1))?.files[0].file, "a.ts");
  assert.equal(changeOf(tool("web:a", "tool:1")), null);
  assert.equal(changeOf(gate("F", "plan")), null);
  // a calls detail shows as one line and says when there is more
  {
    assert.deepEqual(oneLine("npm test"), { line: "npm test", more: false });
    assert.deepEqual(oneLine("\n  ls\nrm -rf x"), { line: "ls", more: true });
    const cut = oneLine("x".repeat(300), 10);
    assert.deepEqual([cut.line, cut.more], [`${"x".repeat(9)}…`, true]);
  }
  // the card shows a plans tasks and a specs criteria and leaves out what has not their shape
  {
    const plan = {
      ...gate("F", "plan"),
      data: {
        tasks: [{ id: "t1", role: "ui-engineer", instruction: "Draw it\nwell" }, { id: "t2" }],
      },
    };
    assert.deepEqual(planOf(plan), [{ id: "t1", role: "ui-engineer", text: "Draw it" }]);
    const spec = {
      ...gate("F", "spec"),
      data: { acceptanceCriteria: [{ text: "It adds up" }, 5] },
    };
    assert.deepEqual(criteriaOf(spec), ["It adds up"]);
    assert.deepEqual([planOf(spec), criteriaOf(plan), planOf(gate("F", "plan"))], [[], [], []]);
    // whose work it is: the task's own role at the change gate, else the gate's
    const tasks = [{ id: "t1", role: "ui-engineer", dependsOn: [], status: "gate" as const }];
    const part = { ...gate("F", "change"), taskId: "t1" } as SlipMessage;
    assert.equal(slipRole(part, [feature("F", { tasks })]), "ui-engineer");
    assert.equal(slipRole(part, []), "software-engineer");
    assert.equal(slipRole(gate("F", "bugs"), []), "quality-assurance");
    assert.equal(slipRole(tool("web:a", "t"), []), "software-engineer");
  }
  // the checks of a change read in words
  {
    const d = changeOf(change("web:a", 1, { rounds: 2 }));
    assert.equal(d && checksNote(d), "Checks, round 2:");
    const none = changeOf(change("web:a", 1, { rounds: 0, checks: [] }));
    assert.equal(none && checksNote(none), "No checks ran on it.");
  }
  // no checks ran is said only when no round ran
  {
    const ran = changeOf(change("web:a", 1, { rounds: 1, checks: [] }));
    assert.equal(ran && checksNote(ran), "Checks, round 1: none declared.");
    const none = changeOf(change("web:a", 1, { rounds: 0, checks: [] }));
    assert.equal(none && checksNote(none), "No checks ran on it.");
  }
  // a slips head names the feature only for a gate of a feature the chat does not own
  {
    const own = ["F1"];
    assert.equal(headFeature(gate("F1", "plan"), own), undefined); // this chat's feature
    assert.equal(headFeature(gate("F2", "plan"), own), "F2"); // no chat owns it: docked in every one
    assert.equal(headFeature(change("web:a", 1), own), undefined);
    assert.equal(headFeature(change("web:a", 1), []), undefined);
  }
  // edges: every gate has its own title, a tool call with no data is still named, an edited plan says so,
  // each kind has a hint for its box, and a detail of only blank lines is one empty line
  const TITLES: [string, string][] = [
    ["spec", "The requirements are ready for you"],
    ["plan", "The plan is ready for you"],
    ["change", "A finished part is ready for you"],
    ["bugs", "QA found bugs: is this list right?"],
    ["done", "The work is ready for you"],
    ["", "Your decision is needed"],
  ];
  for (const [name, want] of TITLES) assert.equal(slipTitle(gate("F", name)), want, name);
  const bare: SlipMessage = { ...tool("web:a", "t"), data: undefined };
  assert.match(slipSays(bare), /A tool call is waiting/);
  assert.deepEqual(choices(bare)[1], {
    label: "Approve this tool for this chat",
    approve: true,
    scope: "chat",
  });
  assert.equal(toolOf(bare), null);
  assert.equal(choices(change("web:a", 1), true)[0].label, "Approve edited");
  assert.match(reasonHint(tool("web:a", "t")), /optional/);
  assert.match(reasonHint(change("web:a", 1)), /What should change/);
  assert.match(reasonHint(gate("F", "plan")), /What should change/);
  assert.deepEqual(oneLine("  \n\n  "), { line: "", more: false });
  assert.deepEqual(oneLine("a\n\n"), { line: "a", more: false });
  assert.deepEqual(oneLine("x".repeat(10), 10), { line: "x".repeat(10), more: false }); // as long as the limit fits
  assert.deepEqual(oneLine("Sửa lỗi đăng nhập", 6), { line: "Sửa l…", more: true });
  assert.equal(
    slipSays(gate("F", "weird")),
    "Your decision is needed - F: the weird gate is waiting for you",
  );
  assert.equal(answerBody(gate("F", "plan"), { approved: false, reason: "x" }).output, undefined);
});

test("test_the_bell_lists_each_waiting_slip_and_the_transcript_never_holds_a_tool_slip", () => {
  // the bell has one row for each slip waiting and opens the chat that holds it
  {
    const rows = bellRows({
      features: [
        feature("F", { title: "Login", chat: "web:z", waiting: { gate: "plan", taskId: null } }),
      ],
      slips: [
        gate("F", "plan"),
        tool("web:a", "tool:1"),
        tool("web:a", "tool:2", { tool: "Edit", detail: "src/a.ts" }),
        change("web:b", 4),
      ],
      notes: [],
      conns: null,
      seen: 0,
      acked: [],
    }).need;
    assert.deepEqual(
      rows.map((r) => [r.key, r.head, r.when]),
      [
        ["F|gate:plan:", "The plan is ready for you", "gate"],
        ["web:a|tool:1", "Allow this step?", "tool"],
        ["web:a|tool:2", "Allow this step?", "tool"],
        ["web:b|change:4", "The change is ready for you", "change"],
      ],
    );
    assert.deepEqual(
      rows.map((r) => r.open),
      [
        { kind: "slip", id: "F|gate:plan:", chat: "web:z" },
        { kind: "slip", id: "web:a|tool:1", chat: "web:a" },
        { kind: "slip", id: "web:a|tool:2", chat: "web:a" },
        { kind: "slip", id: "web:b|change:4", chat: "web:b" },
      ],
    );
    assert.equal(rows[0].sub, "Login · F");
    assert.equal(rows[1].sub, "npm test");
  }
  // a feature waiting with no slip in the list is not in the bell
  {
    const rows = bellRows({
      features: [feature("F", { waiting: { gate: "plan", taskId: null } })],
      slips: [],
      notes: [],
      conns: null,
      seen: 0,
      acked: [],
    });
    assert.deepEqual(rows.need, []);
  }
  // a tool slip is no line of the transcript and a change slip put up again is not a second line
  {
    const t = tool("web:a", "tool:1");
    assert.deepEqual(applyBatch([], [t]), []);
    const c = { ...change("web:a", 1), id: 7 };
    const once = applyBatch([], [c]);
    assert.equal(once.length, 1);
    assert.equal(applyBatch(once, [{ ...c, id: undefined }]).length, 1); // as it was
    assert.equal(applyBatch(once, [{ ...c, text: "Change #1: 2 files" }]).length, 2); // it changed
    // a gate asked again with the same words is a new line
    const g = gate("F", "plan");
    assert.equal(applyBatch(applyBatch([], [g]), [g]).length, 2);
  }
});
