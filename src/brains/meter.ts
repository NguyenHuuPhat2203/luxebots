/**
 * What the process may still use of its provider, read in one place: `Meter` keeps the last
 * quota reading, and `Metered` is the brain every agent runs on, whoever built it (a feature, a
 * chat, a routine, the inbox), so a limit one of them hits is known to all of them.
 */
import type { BrainRequest, BrainResult, Trace } from "../core/domain.ts";
import type { RateLimit } from "../core/wire.ts";
import { Brain } from "./brain.ts";

export class Meter {
  private reading: RateLimit | null = null;

  /** The last quota reading any agent of the process reported, or null. */
  quota(): RateLimit | null {
    return this.reading;
  }

  heard(reading: RateLimit): void {
    this.reading = reading;
  }
}

/** A brain that tells `meter` what its runs say of the quota. */
export class Metered extends Brain {
  private readonly inner: Brain;
  private readonly meter: Meter;

  constructor(inner: Brain, meter: Meter) {
    super();
    this.inner = inner;
    this.meter = meter;
  }

  /** A run nobody traces stays untraced: its quota reading is not heard. */
  override run(request: BrainRequest, trace?: Trace, signal?: AbortSignal): Promise<BrainResult> {
    const heard: Trace | undefined =
      trace &&
      ((ev) => {
        if (ev.kind === "rate_limit") this.meter.heard(ev.input);
        trace(ev);
      });
    return this.inner.run(request, heard, signal);
  }
}
