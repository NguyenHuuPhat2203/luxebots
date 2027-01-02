export type FailureKind = "poll" | "gateway" | "event" | "send" | "pump" | "token";

export class FailureLog {
  private failure: { readonly kind: FailureKind; readonly text: string } | null = null;

  get text(): string {
    return this.failure ? `${this.failure.kind}: ${this.failure.text}` : "";
  }

  record(kind: FailureKind, text: string): void {
    this.failure = { kind, text };
  }

  recordUnlessOtherKindShows(kind: FailureKind, text: string): void {
    if (this.failure === null || this.failure.kind === kind) this.record(kind, text);
  }

  clear(kind: FailureKind): void {
    if (this.failure?.kind === kind) this.failure = null;
  }

  clearAll(): void {
    this.failure = null;
  }
}
