import type { SlipKind, SlipOutcome, WatchSeverity } from "../core/wire.ts";
import { FakeHumans, type Humans } from "../orchestrator/ports.ts";
import type { ToolSlipSink } from "./approvals.ts";
import type { ChangeSlipSink as ChangeSlips } from "./changes.ts";
import type { DeveloperHumans } from "./developer.ts";
import type { Reports } from "./steering.ts";

export type ChatSlipKind = Exclude<SlipKind, "gate">;

export const watchdogLine = (severity: WatchSeverity, note: string): string =>
  `watchdog (${severity}): ${note}`;

export type ChatHumans = Humans &
  ToolSlipSink &
  ChangeSlips &
  Reports &
  DeveloperHumans & { aside(chat: string, text: string): Promise<void> };

export class FakeChatHumans extends FakeHumans {
  readonly slips: [string, ChatSlipKind, string][] = [];
  readonly settled: [string, ChatSlipKind, string, SlipOutcome][] = [];
  readonly read: [string, string][] = [];
  readonly watchdogs: [string, WatchSeverity, string][] = [];

  async aside(chat: string, text: string): Promise<void> {
    await this.notify(chat, text);
  }

  slip(chat: string, kind: ChatSlipKind, key: string, text: string): void {
    this.slips.push([chat, kind, key]);
    this.texts.push(text);
  }

  slipClosed(chat: string, kind: ChatSlipKind, key: string, outcome: SlipOutcome): void {
    this.settled.push([chat, kind, key, outcome]);
  }

  delivered(chat: string, id: string): void {
    this.read.push([chat, id]);
  }

  watchdog(chat: string, severity: WatchSeverity, note: string): void {
    this.watchdogs.push([chat, severity, note]);
  }
}
