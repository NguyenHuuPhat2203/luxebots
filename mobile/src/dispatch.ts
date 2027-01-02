import type { Mode, StatusBody } from "../../src/core/wire.ts";
import { lobbyBody } from "../../ui/src/api.ts";
import type { Pic } from "../../ui/src/composer.ts";
import type { TaskLocation } from "../../ui/src/types.ts";
import type { KeyValueStore } from "./machines.ts";

export const DISPATCH_DEFAULTS_KEY = "luxebots.mobile.dispatch.v1";

export interface DispatchPick {
  readonly mode: Mode;
  readonly place: TaskLocation;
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
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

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
  const record = raw as Record<string, unknown>;
  const mode: Mode = record.mode === "team" ? "team" : "one";
  const place: TaskLocation = record.place === "folder" ? "folder" : "copy";
  const model =
    typeof record.model === "string" && record.model.trim() !== ""
      ? record.model.trim()
      : DEFAULT_DISPATCH_PICK.model;
  const effort =
    typeof record.effort === "string" && record.effort.trim() !== ""
      ? record.effort.trim()
      : DEFAULT_DISPATCH_PICK.effort;
  return { mode, place, model, effort };
}

function projectKey(machineId: string, repo: string): string {
  return JSON.stringify([machineId, repo]);
}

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

export function buildDispatchPayload(input: {
  text: string;
  chat: string;
  pick: DispatchPick;
  status: Pick<StatusBody, "isTeamEnabled" | "canUseCopies"> | null;
  images?: readonly Pick<Pic, "mediaType" | "data">[];
}): { ok: true; body: ReturnType<typeof lobbyBody> } | { ok: false; error: string } {
  const text = input.text.trim();
  const images: Pic[] = (input.images ?? []).map((image) => ({
    mediaType: image.mediaType,
    data: image.data,
    name: "image",
  }));

  if (text === "" && images.length === 0) {
    return { ok: false, error: "Enter a task or attach an image." };
  }
  if (text.startsWith("/") && images.length > 0) {
    return { ok: false, error: "Commands cannot include images." };
  }

  const mode: Mode = input.status?.isTeamEnabled === false ? "one" : input.pick.mode;
  const place: TaskLocation = input.status?.canUseCopies === false ? "folder" : input.pick.place;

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
