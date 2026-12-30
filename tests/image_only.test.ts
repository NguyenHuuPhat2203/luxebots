import assert from "node:assert/strict";
import { test } from "node:test";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { FakeBrain } from "../src/brains/brain.ts";
import { ClaudeBrain, type QueryFn } from "../src/brains/claude.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type Image, newBrainRequest, newBrainResult } from "../src/core/domain.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { lobbyDeps, newLobby, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const PNG: Image = { media_type: "image/png", data: Buffer.from("png bytes").toString("base64") };

test("test_a_message_of_images_only_reaches_the_developer_without_the_router_and_titles_its_chat", async () => {
  {
    // a message of images only reaches the developer without the router
    freshHome();
    const brain = new FakeBrain(newBrainResult({ session_id: "s-dev", text: "seen" }));
    const sessions = new InMemorySessionStore();
    const human = new FakeChatHumans();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());
    await lobby.say("", { chat: "web:1", images: [PNG, PNG] }).promise;
    assert.equal(brain.requests.length, 1); // the developer only: nothing asked the router
    assert.equal(brain.requests[0].claude_code, true);
    assert.equal(brain.requests[0].instruction, "");
    assert.deepEqual(brain.requests[0].images, [PNG, PNG]);
  }
  {
    // the user message of an images only turn holds image blocks and no empty text
    freshHome();
    const sent: SDKUserMessage[] = [];
    const query: QueryFn = ({ prompt }) =>
      // biome-ignore lint/correctness/useYield: it only reads the prompt
      (async function* (): AsyncGenerator<SDKMessage> {
        if (typeof prompt === "string") return;
        for await (const m of prompt) sent.push(m);
      })();
    const req = newBrainRequest({ system_prompt: "", instruction: "", cwd: tmpDir() });
    const pdf: Image = { media_type: "application/pdf", data: "JVBERg==", name: "paper.pdf" };
    await new ClaudeBrain({ query }).run({ ...req, images: [PNG, pdf] }).catch(() => undefined); // no result: a BrainError
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].message.content, [
      { type: "image", source: { type: "base64", ...PNG } },
      {
        type: "document",
        title: "paper.pdf",
        source: { type: "base64", media_type: "application/pdf", data: "JVBERg==" },
      },
    ]);
  }
  {
    // a chat of images only is titled by its image count and words win
    freshHome();
    const log = new UiLog();
    const human = (text: string, images?: number) => ({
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
    const title = (id: string) => log.chats([]).find((c) => c.id === id)?.title;
    assert.equal(title("web:1"), "1 image");
    assert.equal(title("web:2"), "fix the bell");
    assert.equal(title("web:3"), "later words");
    log.append("web:4", human("", 2));
    assert.equal(title("web:4"), "2 images");
    log.append("web:5", { ...human("", 1), pdfs: ["paper.pdf", "b.pdf"] });
    assert.equal(title("web:5"), "paper.pdf");
  }
  {
    // carried image only steers are words of nothing for the router and the model
    freshHome();
    const brain = new FakeBrain(newBrainResult({ session_id: "s-dev", text: "seen" }));
    const sessions = new InMemorySessionStore();
    const human = new FakeChatHumans();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());
    // two image-only steers carried into a turn are joined by a blank line
    await lobby.say("\n\n", { chat: "web:1", images: [PNG, PNG] }).promise;
    assert.equal(brain.requests.length, 1); // the developer only: the router had nothing to read
    assert.equal(brain.requests[0].claude_code, true);

    const sent: SDKUserMessage[] = [];
    const query: QueryFn = ({ prompt }) =>
      // biome-ignore lint/correctness/useYield: it only reads the prompt
      (async function* (): AsyncGenerator<SDKMessage> {
        if (typeof prompt === "string") return;
        for await (const m of prompt) sent.push(m);
      })();
    const req = newBrainRequest({ system_prompt: "", instruction: "\n\n", cwd: tmpDir() });
    await new ClaudeBrain({ query }).run({ ...req, images: [PNG, PNG] }).catch(() => undefined);
    const content = sent[0]?.message.content;
    assert.ok(Array.isArray(content));
    assert.deepEqual(
      content.map((b) => b.type),
      ["image", "image"], // the API refuses a text block of only whitespace
    );
  }
});
