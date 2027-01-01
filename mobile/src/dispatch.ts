/**
 * Pure QuickDispatch helpers for mobile: chat ID generation, per-project pick persistence,
 * capability clamping against `StatusBody`, and 1-tap rejection reason presets.
 */

import type { StatusBody } from "../../src/core/wire.ts";
import { lobbyBody } from "../../ui/src/api.ts";
import type { Pic } from "../../ui/src/compose.ts";
import type { Mode, Place } from "../../ui/src/types.ts";
import type { KeyValueStore } from "./machines.ts";

export const DISPATCH_DEFAULTS_KEY = "luxebots.mobile.dispatch.v1";

export interface DispatchPick {
  readonly mode: Mode;
  readonly place: Place;
  readonly model: string;
  readonly effort: string;
}

export const DEFAULT_DISPATCH_PICK: DispatchPick = {
  mode: "one",
  place: "copy",
  model: "auto",
  effort: "auto",
};

export const REJECT_PRESETS: readonly string[] = [
  "Fix failing checks",
  "Keep changes smaller",
  "Wrong approach, rethink",
  "Wait, explain first",
];

function defaultRandomHex(): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Generate a mobile chat id (`web:<8hex>`) matching desktop `UiLog.chats()` requirements. */
export function newMobileChatId(randomHex: () => string = defaultRandomHex): string {
  const raw = randomHex()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, "");
  const hex = (raw || defaultRandomHex()).slice(0, 8).padEnd(8, "0");
  return `web:${hex}`;
}

function normalizePick(raw: unknown): DispatchPick {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_DISPATCH_PICK };
  }
  const rec = raw as Record<string, unknown>;
  const mode: Mode = rec.mode === "team" ? "team" : "one";
  const place: Place = rec.place === "folder" ? "folder" : "copy";
  const model =
    typeof rec.model === "string" && rec.model.trim() !== ""
      ? rec.model.trim()
      : DEFAULT_DISPATCH_PICK.model;
  const effort =
    typeof rec.effort === "string" && rec.effort.trim() !== ""
      ? rec.effort.trim()
      : DEFAULT_DISPATCH_PICK.effort;
  return { mode, place, model, effort };
}

function projectKey(machineId: string, repo: string): string {
  return JSON.stringify([machineId, repo]);
}

/** Persistent per-(machine, repo) task dispatch defaults backed by a `KeyValueStore`. */
export class DispatchDefaults {
  private readonly store: KeyValueStore;

  constructor(store: KeyValueStore) {
    this.store = store;
  }

  get(machineId: string, repo: string): DispatchPick {
    const map = this.load();
    return normalizePick(map[projectKey(machineId, repo)]);
  }

  set(machineId: string, repo: string, pick: DispatchPick): void {
    const map = this.load();
    map[projectKey(machineId, repo)] = normalizePick(pick);
    this.store.setItem(DISPATCH_DEFAULTS_KEY, JSON.stringify(map));
  }

  private load(): Record<string, unknown> {
    const raw = this.store.getItem(DISPATCH_DEFAULTS_KEY);
    if (!raw) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, unknown>;
  }
}

/**
 * Validate draft input, clamp `mode`/`place` against server capabilities (`flows`/`copies`),
 * and build the `POST /api/lobby` JSON body using `lobbyBody`.
 */
export function buildDispatchPayload(input: {
  text: string;
  chat: string;
  pick: DispatchPick;
  status: Pick<StatusBody, "flows" | "copies"> | null;
  images?: readonly Pick<Pic, "media_type" | "data">[];
}): { ok: true; body: ReturnType<typeof lobbyBody> } | { ok: false; error: string } {
  const text = input.text.trim();
  const images = input.images ?? [];

  if (text === "" && images.length === 0) {
    return { ok: false, error: "Enter a task or attach an image." };
  }
  if (text.startsWith("/") && images.length > 0) {
    return { ok: false, error: "Commands cannot include images." };
  }

  const mode: Mode = input.status?.flows === false ? "one" : input.pick.mode;
  const place: Place = input.status?.copies === false ? "folder" : input.pick.place;

  return {
    ok: true,
    body: lobbyBody(
      text,
      input.chat,
      {
        model: input.pick.model,
        effort: input.pick.effort,
        mode,
        ...(mode === "one" ? { place } : {}),
      },
      images,
    ),
  };
}
