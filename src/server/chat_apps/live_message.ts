import { errorText, isSystemFailure } from "../../std/errors.ts";

export const EDIT_INTERVAL_MS = 1500;
export const STOP_BUTTON_ID = "stop";

export class LiveMessage {
  text: string;
  sentAt: number;

  constructor(text: string, now: number) {
    this.text = text;
    this.sentAt = now;
  }

  isEditDue(tail: string, now: number): boolean {
    return tail !== this.text && now - this.sentAt >= EDIT_INTERVAL_MS;
  }

  markSent(tail: string, now: number): void {
    this.text = tail;
    this.sentAt = now;
  }
}

export interface LiveMessagePort<Live extends LiveMessage> {
  clock(): number;
  post(chat: string, text: string): Promise<unknown>;
  openLive(chat: string, tail: string, now: number): Promise<Live>;
  updateLive(chat: string, live: Live, tail: string, now: number): Promise<void>;
  finishLive(chat: string, live: Live, text: string): Promise<void>;
  closeLive(chat: string, live: Live): Promise<void>;
  fail(kind: "send", text: string): void;
}

export class LiveMessages<Live extends LiveMessage> {
  private readonly lives = new Map<string, Live>();
  private readonly port: LiveMessagePort<Live>;

  constructor(port: LiveMessagePort<Live>) {
    this.port = port;
  }

  reset(): void {
    this.lives.clear();
  }

  async finish(chat: string, text: string): Promise<void> {
    const live: Live | undefined = this.lives.get(chat);
    this.lives.delete(chat);
    if (live !== undefined) {
      try {
        await this.port.finishLive(chat, live, text);
        return;
      } catch (error) {
        if (!isSystemFailure(error)) throw error;
      }
    }
    await this.port.post(chat, text);
  }

  async show(chat: string, tail: string, isRunning: boolean): Promise<void> {
    const live: Live | undefined = this.lives.get(chat);
    const now: number = this.port.clock();
    try {
      if (isRunning && tail !== "") {
        if (live === undefined) this.lives.set(chat, await this.port.openLive(chat, tail, now));
        else await this.port.updateLive(chat, live, tail, now);
      } else if (live !== undefined) {
        this.lives.delete(chat);
        await this.port.closeLive(chat, live);
      }
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      this.port.fail("send", errorText(error));
    }
  }
}
