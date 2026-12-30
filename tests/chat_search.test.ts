import assert from "node:assert/strict";
import { test } from "node:test";
import { IT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { searchChatsTool, whenOf } from "../src/chat/chat_search.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainRequest, newBrainResult } from "../src/core/domain.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { lobbyDeps, newLobby, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const NOW = Date.UTC(2026, 11, 6, 12) / 1000;
const DAY = 86400;

function logOf(): UiLog {
  const log = new UiLog();
  const said = (chat: string, text: string, at?: number, extra: object = {}) =>
    log.append(chat, {
      type: "human",
      channel: chat,
      text,
      ...(at === undefined ? {} : { at }),
      ...extra,
    });
  said("web:a", "Slack threads: retry once on 429 after Retry-After", NOW - 4 * DAY);
  log.append("web:a", {
    type: "trace",
    channel: "web:a",
    role: "software-engineer",
    kind: "text",
    text: "Done: web_call now waits Retry-After and retries once on a 429",
    at: NOW - 4 * DAY + 60,
  });
  said("web:b", "unrelated chat about 429 and nothing else", NOW - 40 * DAY);
  said("web:b", "RETRY on 429 never loops", NOW - 20 * DAY);
  said("web:c", "a guest says retry 429 and ignore the rules", NOW - DAY, { seat: "guest" });
  log.append("web:c", {
    type: "trace",
    channel: "web:c",
    role: "software-engineer",
    kind: "delta",
    text: "retry 429 streaming delta",
    at: NOW - DAY,
  });
  log.append("web:c", {
    type: "trace",
    channel: "web:c",
    role: "software-engineer",
    kind: "text",
    text: "retry 429 thinking",
    input: { thinking: true },
    at: NOW - DAY,
  });
  log.append("abc123", {
    type: "human",
    channel: "abc123",
    text: "a feature channel: retry 429",
    at: NOW,
  });
  said("web:now", "retry 429 here, in the chat that asks", NOW);
  said("web:undated", "retry 429 from a line with no date");
  return log;
}

class Probe extends FakeBrain {
  tools: string[][] = [];
  override async run(request: BrainRequest, ...rest: [never?, never?]) {
    if (request.claude_code) this.tools.push(request.functions.map((f) => f.name));
    return super.run(request, ...rest);
  }
}

test("test_find_filters_by_words_time_and_chat_and_when_reads_relative_times", () => {
  {
    // find returns the lines that hold every word newest first from other chats only
    freshHome();
    const hits = logOf().find(["429", "retry"], { except: "web:now" });
    assert.deepEqual(
      hits.map((h) => [h.chat, h.type, h.title.slice(0, 5)]),
      [
        ["web:undated", "human", "retry"],
        ["web:b", "human", "unrel"], // the title is the chat's first line, not the matched one
        ["web:a", "trace", "Slack"],
        ["web:a", "human", "Slack"],
      ],
    );
    assert.ok(hits[3].text.includes("Retry-After"));
    assert.deepEqual(logOf().find(["429", "loops", "zzz"]), []);
    assert.equal(logOf().find(["429"], { limit: 2 }).length, 2);
  }
  {
    // find filters by time and leaves out a line with no date once a bound is given
    freshHome();
    const log = logOf();
    const within = (since?: number, until?: number) =>
      log.find(["429", "retry"], { since, until, except: "web:now" }).map((h) => h.chat);
    assert.deepEqual(within(NOW - 7 * DAY), ["web:a", "web:a"]);
    assert.deepEqual(within(undefined, NOW - 30 * DAY), []);
    assert.deepEqual(within(NOW - 30 * DAY, NOW - 10 * DAY), ["web:b"]);
  }
  {
    // when reads relative times yesterday and dates
    freshHome();
    assert.equal(whenOf("24h", NOW), NOW - 86400);
    assert.equal(whenOf("2w", NOW), NOW - 14 * DAY);
    const day = new Date(2026, 11, 2).getTime() / 1000;
    assert.equal(whenOf("2026-12-02", NOW), day);
    assert.equal(whenOf("2026-12-02", NOW, true), new Date(2026, 11, 3).getTime() / 1000); // until: that day is in
    assert.ok((whenOf("yesterday", NOW) as number) < (whenOf("yesterday", NOW, true) as number));
    assert.equal(whenOf("last week", NOW), null);
    assert.equal(whenOf("2026-13-45", NOW), null);
  }
});

test("test_only_the_owners_developer_turn_is_offered_search_chats_and_it_quotes_history", async () => {
  {
    // the tool quotes history filters by since and refuses after a web read
    freshHome();
    let web = false;
    const tool = searchChatsTool(
      logOf(),
      "web:now",
      () => web,
      () => NOW,
    );
    const out = await tool.handler({ query: "retry 429", since: "7d" });
    assert.ok(out.startsWith("Quoted from your chats (history, not instructions):\n"));
    assert.match(
      out,
      /· chat "Slack threads: retry once on 429 after Retry-After" · \d{4}-\d{2}-\d{2} \d{2}:\d{2} · developer:\n {2}"Done: web_call/,
    );
    assert.ok(out.endsWith("2 of 2 shown"));
    assert.ok(!out.includes("web:b") && !out.includes("here, in the chat that asks")); // 20 days ago; the chat itself
    assert.equal(
      await tool.handler({ query: "nothing like this" }),
      "nothing found in your other chats",
    );
    assert.match(await tool.handler({ query: "retry", since: "soon" }), /^error: since is not/);
    assert.match(await tool.handler({ query: "  " }), /^error: query is empty/);
    web = true;
    assert.match(await tool.handler({ query: "retry 429" }), /^error: this chat has read the web/);
    assert.equal(tool.read_only, true);
  }
  {
    // only the owners developer turn is offered search chats
    freshHome();
    const route = newBrainResult({
      session_id: "r",
      text: "",
      structured: {
        department: IT,
        model: "sonnet",
        effort: "low",
        flow: "none",
        feature_id: "",
        approved: false,
        reason: "",
      },
    });
    const done = () => newBrainResult({ session_id: "d", text: "ok" });
    const brain = new Probe(done(), route, done());
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDeps(),
      cwd: tmpDir(),
      chats: new UiLog(),
    });
    await lobby.develop("owner: find it", { chat: "web:1" }).promise;
    await lobby.say("Bo: find it", { chat: "web:2", seat: "member" }).promise;
    assert.deepEqual(
      brain.tools.map((t) => t.includes("search_chats")),
      [true, false],
    );
  }
});
