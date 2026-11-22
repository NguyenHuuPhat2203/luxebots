/**
 * Ports the orchestrator needs from the outside world, plus in-memory fakes.
 *
 * Real adapters (Slack, docker-compose staging, deploy script) plug in here.
 * Humans answer through the adapter by emitting APPROVED/REJECTED events.
 */
import type { Json } from "../compat.ts";
import type { Gate } from "./state.ts";

export abstract class HumanChannel {
  /** Present a decision to the right human; the answer arrives later as an event. */
  abstract ask(
    feature_id: string,
    gate: Gate,
    text: string,
    task_id: string | null,
    data?: Json | null,
  ): Promise<void>;

  abstract notify(feature_id: string, text: string): Promise<void>;
}

export abstract class Infra {
  /** Build staging from the latest state of every repo; return when reachable. */
  abstract bringUpStaging(feature_id: string): Promise<void>;

  /** Deploy the exact version set that passed staging. */
  abstract deploy(feature_id: string): Promise<void>;
}

export class FakeHumanChannel extends HumanChannel {
  asked: [string, Gate, string | null][] = [];
  notices: [string, string][] = [];
  texts: string[] = [];

  override async ask(
    feature_id: string,
    gate: Gate,
    text: string,
    task_id: string | null,
    _data: Json | null = null,
  ): Promise<void> {
    this.asked.push([feature_id, gate, task_id]);
    this.texts.push(text);
  }

  override async notify(feature_id: string, text: string): Promise<void> {
    this.notices.push([feature_id, text]);
  }
}

export class FakeInfra extends Infra {
  calls: string[] = [];

  override async bringUpStaging(feature_id: string): Promise<void> {
    this.calls.push(`staging:${feature_id}`);
  }

  override async deploy(feature_id: string): Promise<void> {
    this.calls.push(`deploy:${feature_id}`);
  }
}
