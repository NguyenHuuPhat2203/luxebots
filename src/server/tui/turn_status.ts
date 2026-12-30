const TICK_MS = 1000;

export class TurnStatus {
  private readonly onTick: () => void;
  private ticker: NodeJS.Timeout | undefined;
  private startedAt: number = 0;
  private running: boolean = false;
  currentTool: string = "";
  queuedCount: number = 0;
  isPaused: boolean = false;
  readonly unreadIds: Set<string> = new Set();

  constructor(onTick: () => void) {
    this.onTick = onTick;
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();
    this.currentTool = "";
    this.ticker = setInterval(this.onTick, TICK_MS);
    this.ticker.unref();
  }

  finish(): void {
    this.running = false;
    this.unreadIds.clear();
    clearInterval(this.ticker);
    this.ticker = undefined;
  }

  resetQueue(): void {
    this.queuedCount = 0;
    this.isPaused = false;
  }

  runningLine(): string {
    const seconds: number = Math.floor((Date.now() - this.startedAt) / 1000);
    const counts: string[] = [
      this.queuedCount > 0 ? `${this.queuedCount} queued` : "",
      this.unreadIds.size > 0 ? `${this.unreadIds.size} not read yet` : "",
    ].filter(Boolean);
    return [
      `${this.currentTool || "working"} ${seconds}s`,
      ...counts,
      "Esc stops",
      "Enter steers",
      "Alt+Enter queues",
    ].join(" · ");
  }

  pausedNote(): string {
    return this.queuedCount > 0 && this.isPaused
      ? `${this.queuedCount} queued, paused · /next sends`
      : "";
  }
}
