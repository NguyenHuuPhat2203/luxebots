import { randomUUID, type UUID } from "node:crypto";
import type { SDKAssistantMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type Attachment,
  type BrainRequest,
  INSTRUCTION_READ,
  PDF,
  type RequestLive,
  type Steer,
} from "../core/domain.ts";
import { Latch } from "../std/aio.ts";

type UserContent = SDKUserMessage["message"]["content"];
type WaitForSteer = NonNullable<RequestLive["steers"]>;

interface UnreadFollowUp {
  readonly steerId: string;
  writtenDuringId: string | null;
}

function ignoreAbandonedWait(): void {}

export class FollowUps {
  private readonly unread: Map<string, UnreadFollowUp> = new Map();
  private latestMessageId: string | null = null;
  private isInstructionRead: boolean = false;
  private readonly runOver: Latch = new Latch();

  prompt(request: BrainRequest): string | AsyncIterable<SDKUserMessage> {
    if (request.images.length === 0 && request.live.steers === null) return request.instruction;
    return this.stream(request);
  }

  private async *stream(request: BrainRequest): AsyncGenerator<SDKUserMessage> {
    yield userMessage(contentBlocks(request.instruction, request.images), randomUUID());
    const waitForSteer = request.live.steers;
    while (waitForSteer !== null) {
      const steer = await this.nextSteer(waitForSteer);
      if (steer === undefined) return;
      const uuid = randomUUID();
      this.unread.set(uuid, { steerId: steer.id, writtenDuringId: this.latestMessageId });
      const content =
        steer.images.length === 0 ? steer.text : contentBlocks(steer.text, steer.images);
      yield userMessage(content, uuid);
    }
  }

  private async nextSteer(waitForSteer: WaitForSteer): Promise<Steer | undefined> {
    const wait = new AbortController();
    const outcome: { steer?: Steer } = {};
    const arrived = waitForSteer(wait.signal).then((steer) => {
      outcome.steer = steer;
    });
    const over = this.runOver.wait(wait.signal);
    arrived.catch(ignoreAbandonedWait);
    over.catch(ignoreAbandonedWait);
    try {
      await Promise.race([arrived, over]);
    } finally {
      wait.abort();
    }
    return outcome.steer;
  }

  markRead(message: SDKAssistantMessage, request: BrainRequest): void {
    const isMainAgent = message.parent_tool_use_id === null;
    if (isMainAgent && !this.isInstructionRead) {
      this.isInstructionRead = true;
      request.live.onDelivered?.(INSTRUCTION_READ);
    }
    const listedUuids = message.user_message_uuids;
    const messageId = message.message.id;
    for (const [uuid, followUp] of this.unread) {
      const isRead = listedUuids
        ? listedUuids.includes(uuid)
        : isMainAgent &&
          followUp.writtenDuringId !== null &&
          followUp.writtenDuringId !== messageId;
      if (isRead) {
        this.unread.delete(uuid);
        request.live.onDelivered?.(followUp.steerId);
      } else if (isMainAgent && followUp.writtenDuringId === null) {
        followUp.writtenDuringId = messageId;
      }
    }
    if (isMainAgent) this.latestMessageId = messageId;
  }

  end(): void {
    this.runOver.set();
  }
}

function contentBlocks(text: string, attachments: readonly Attachment[]): UserContent {
  const isTextSendable = text.trim() !== "";
  return [
    ...attachments.map(({ mediaType, data, name }) =>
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
    ...(isTextSendable ? [{ type: "text" as const, text }] : []),
  ];
}

function userMessage(content: UserContent, uuid: UUID): SDKUserMessage {
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid };
}
