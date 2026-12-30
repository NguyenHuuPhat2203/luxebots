import assert from "node:assert/strict";
import { test } from "node:test";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { FakeBrain } from "../src/brains/brain.ts";
import { ClaudeBrain, type QueryFunction } from "../src/brains/claude.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type Attachment, newBrainRequest, newBrainResult } from "../src/core/domain.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { lobbyDependencies, newLobby, temporaryFolder } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const PNG: Attachment = {
  mediaType: "image/png",
  data: Buffer.from("png bytes").toString("base64"),
};

test("test_a_message_of_images_only_reaches_the_developer_without_the_router_and_titles_its_chat", async () => {
  {
    freshHome();
    const brain = new FakeBrain(newBrainResult({ sessionId: "s-dev", text: "seen" }));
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
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());
    await lobby.say("", { chat: "web:1", images: [PNG, PNG] }).promise;
    assert.equal(brain.requests.length, 1);
    assert.equal(brain.requests[0].claudeCode, true);
    assert.equal(brain.requests[0].instruction, "");
    assert.deepEqual(brain.requests[0].images, [PNG, PNG]);
  }
  {
    freshHome();
    const sent: SDKUserMessage[] = [];
    const query: QueryFunction = ({ prompt }: Parameters<QueryFunction>[0]) =>
      (async function* (): AsyncGenerator<SDKMessage> {
        if (typeof prompt === "string") return;
        for await (const message of prompt) sent.push(message);
        yield* [];
      })();
    const req = newBrainRequest({ systemPrompt: "", instruction: "", cwd: temporaryFolder() });
    const pdf: Attachment = { mediaType: "application/pdf", data: "JVBERg==", name: "paper.pdf" };
    await new ClaudeBrain({ query }).run({ ...req, images: [PNG, pdf] }).catch(() => undefined);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].message.content, [
      { type: "image", source: { type: "base64", media_type: PNG.mediaType, data: PNG.data } },
      {
        type: "document",
        title: "paper.pdf",
        source: { type: "base64", media_type: "application/pdf", data: "JVBERg==" },
      },
    ]);
  }
  {
    freshHome();
    const log = new UiLog();
    const human = (text: string, images?: number): Parameters<UiLog["append"]>[1] => ({
      type: "human",
      feature_id: "",
      text,
      ...(images ? { images } : {}),
    });
    log.append("web:1", human("", 1));
    log.append("web:1", human("", 3));
    log.append("web:2", human("", 3));
    log.append("web:2", human("fix the bell", 1));
    log.append("web:3", human("", 2));
    log.append("web:3", human("later words"));
    const title = (id: string): string | undefined => log.chats([]).find((c) => c.id === id)?.title;
    assert.equal(title("web:1"), "1 image");
    assert.equal(title("web:2"), "fix the bell");
    assert.equal(title("web:3"), "later words");
    log.append("web:4", human("", 2));
    assert.equal(title("web:4"), "2 images");
    log.append("web:5", { ...human("", 1), pdfs: ["paper.pdf", "b.pdf"] });
    assert.equal(title("web:5"), "paper.pdf");
  }
  {
    freshHome();
    const brain = new FakeBrain(newBrainResult({ sessionId: "s-dev", text: "seen" }));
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
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());
    await lobby.say("\n\n", { chat: "web:1", images: [PNG, PNG] }).promise;
    assert.equal(brain.requests.length, 1);
    assert.equal(brain.requests[0].claudeCode, true);

    const sent: SDKUserMessage[] = [];
    const query: QueryFunction = ({ prompt }: Parameters<QueryFunction>[0]) =>
      (async function* (): AsyncGenerator<SDKMessage> {
        if (typeof prompt === "string") return;
        for await (const message of prompt) sent.push(message);
        yield* [];
      })();
    const req = newBrainRequest({ systemPrompt: "", instruction: "\n\n", cwd: temporaryFolder() });
    await new ClaudeBrain({ query }).run({ ...req, images: [PNG, PNG] }).catch(() => undefined);
    const content = sent[0]?.message.content;
    assert.ok(Array.isArray(content));
    assert.deepEqual(
      content.map((b) => b.type),
      ["image", "image"],
    );
  }
});
