/** The prompt of a Claude run: the instruction, and the follow-ups the human types while it works. */
import { randomUUID, type UUID } from "node:crypto";
import type { SDKAssistantMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type Attachment,
  type BrainRequest,
  INSTRUCTION_READ,
  PDF,
  type Steer,
} from "../core/domain.ts";
import { Latch } from "../std/aio.ts";

type UserContent = SDKUserMessage["message"]["content"];

/**
 * What a run yields to Claude Code, and what it knows of the follow-ups it yielded and the model
 * has not yet been seen to read: by uuid, the sender's id and the API message the main agent was
 * writing when it was yielded (null: none yet). `frame` is the latest such message; `started`:
 * the main agent has answered, so the instruction was read. One per run.
 */
export class FollowUps {
  private readonly sent = new Map<string, { id: string; frame: string | null }>();
  private frame: string | null = null;
  private started = false;
  private readonly over = new Latch(); // a result is in: follow-ups typed later are the next turn's

  /**
   * Plain text; or streamed user messages: the instruction (with any images), then each
   * follow-up the human types while the run works, until `end`. Claude Code reads one sent
   * during tool calls once they finish; one sent as the run ends starts a turn of its own, in
   * the same run. Each follow-up carries a `uuid` of our own, kept in `sent` with the client's
   * id until an assistant message shows it read (`seen`).
   */
  prompt(request: BrainRequest): string | AsyncIterable<SDKUserMessage> {
    const more = request.steers;
    if (request.images.length === 0 && more === null) return request.instruction;
    return this.stream(request, more);
  }

  private async *stream(
    request: BrainRequest,
    more: BrainRequest["steers"],
  ): AsyncGenerator<SDKUserMessage> {
    yield user(blocks(request.instruction, request.images), randomUUID()); // a uuid, so Claude Code stamps its replies with the list
    while (more !== null) {
      // Whichever wait loses is aborted: a cancelled wait for the next message takes none.
      const wait = new AbortController();
      const got: { next?: Steer } = {};
      const next = more(wait.signal).then((f) => {
        got.next = f;
      });
      const end = this.over.wait(wait.signal);
      next.catch(() => {}); // an aborted wait rejects; the race below already has its outcome
      end.catch(() => {});
      try {
        await Promise.race([next, end]);
      } finally {
        wait.abort();
      }
      const f = got.next;
      if (f === undefined) return; // the run is over: what comes later is the chat's next turn
      const uuid = randomUUID();
      this.sent.set(uuid, { id: f.id, frame: this.frame });
      yield user(f.images.length === 0 ? f.text : blocks(f.text, f.images), uuid);
    }
  }

  /**
   * An assistant message came in: the model has read some follow-ups, and their owner hears of
   * it, once. A frame that carries the list of consumed uuids (the first of a turn) says exactly
   * which. One without it, from the main agent, counts what was yielded while an earlier API
   * message was being written: the model sees input folded in at its next request, so a later
   * frame of the message that was running then proves nothing, and the first of the next does.
   * One yielded before any frame waits for the second message.
   */
  seen(message: SDKAssistantMessage, request: BrainRequest): void {
    const main = message.parent_tool_use_id === null;
    if (main && !this.started) {
      this.started = true;
      request.onDelivered?.(INSTRUCTION_READ);
    }
    const listed = message.user_message_uuids;
    for (const [uuid, s] of this.sent) {
      const read = listed
        ? listed.includes(uuid)
        : main && s.frame !== null && s.frame !== message.message.id;
      if (read) {
        this.sent.delete(uuid);
        request.onDelivered?.(s.id);
      } else if (main && s.frame === null) {
        s.frame = message.message.id;
      }
    }
    if (main) this.frame = message.message.id;
  }

  /** The run is over (a result is in, or it ended): the follow-up stream ends. */
  end(): void {
    this.over.set();
  }
}

/**
 * The images and PDFs, then the text, as the blocks of one user message. Claude Code itself takes a PDF the API refuses (too
 * many pages, a password, broken) out of the conversation, and tells the model why.
 */
function blocks(text: string, images: readonly Attachment[]): UserContent {
  return [
    ...images.map(({ mediaType, data, name }) =>
      mediaType === PDF
        ? {
            type: "document" as const,
            title: name,
            source: { type: "base64" as const, media_type: mediaType, data },
          }
        : {
            type: "image" as const,
            source: { type: "base64" as const, media_type: mediaType, data },
          },
    ),
    ...(text.trim() === "" ? [] : [{ type: "text" as const, text }]), // the API refuses an empty text block, and one of only whitespace
  ];
}

function user(content: UserContent, uuid?: UUID): SDKUserMessage {
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid };
}
