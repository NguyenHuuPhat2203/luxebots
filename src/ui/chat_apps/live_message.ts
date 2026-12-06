/** The message a running turn is shown in: its text as last sent and when, so that it is edited at most every `EDIT_EVERY` ms (the apps' rate limits). */

export const EDIT_EVERY = 1500;

export class LiveMessage {
  text: string;
  at: number;

  constructor(text: string, now: number) {
    this.text = text;
    this.at = now;
  }

  /** Whether `tail` is news and the last send is old enough for another edit. */
  due(tail: string, now: number): boolean {
    return tail !== this.text && now - this.at >= EDIT_EVERY;
  }

  /** `tail` went out at `now`: after it did, so a failed edit is tried again with the next flush. */
  sent(tail: string, now: number): void {
    this.text = tail;
    this.at = now;
  }
}
