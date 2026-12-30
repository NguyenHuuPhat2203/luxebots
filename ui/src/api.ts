import type { ChannelMessage, PdfSpot, Mode } from "../../src/core/wire.ts";
import { PDF, type Pic } from "./composer.ts";
import type { TaskLocation } from "./types.ts";

const SETTLE_POLL_MS = 20;
const CALM_POLLS_WHEN_SETTLED = 2;
const PROJECT_HEADER = "x-luxebots-repo";
const PROJECT_QUERY = "repo";

let projectOnScreen = "";

export const shownProject = (): string => projectOnScreen;

export function showProject(project: string): void {
  projectOnScreen = project;
}

export type StreamStep = "drop" | "deliver" | "deliver_last";

export function streamStep(message: ChannelMessage): StreamStep {
  if (message.type !== "project") return "deliver";
  return message.repo === projectOnScreen ? "drop" : "deliver_last";
}

export function projectUrl(url: string): string {
  if (projectOnScreen === "") return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${PROJECT_QUERY}=${encodeURIComponent(projectOnScreen)}`;
}

export const askingFor = (project: string): RequestInit => ({
  headers: { [PROJECT_HEADER]: encodeURIComponent(project) },
});

function namingProject(init: RequestInit | undefined): RequestInit | undefined {
  if (projectOnScreen === "") return init;
  const headers = new Headers(init?.headers);
  if (!headers.has(PROJECT_HEADER))
    headers.set(PROJECT_HEADER, encodeURIComponent(projectOnScreen));
  return { ...init, headers };
}

export const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export type CallResult<T> = { ok: true; body: T } | { ok: false; error: string; status: number };

let requestsInFlight = 0;

export async function untilRequestsSettle(holdMs: number): Promise<void> {
  const deadlineAt = performance.now() + holdMs;
  let calmPolls = 0;
  while (calmPolls < CALM_POLLS_WHEN_SETTLED && performance.now() < deadlineAt) {
    await new Promise<void>((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
    calmPolls = requestsInFlight > 0 ? 0 : calmPolls + 1;
  }
}

function refusalReason(body: unknown, status: number): string {
  const reason = typeof body === "object" && body !== null && "error" in body ? body.error : null;
  return String(reason ?? `error ${status}`);
}

export async function request<T = Record<string, unknown>>(
  url: string,
  init?: RequestInit,
  fetchFn: typeof fetch = fetch,
): Promise<CallResult<T>> {
  requestsInFlight++;
  try {
    const response = await fetchFn(url, namingProject(init));
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok && body !== undefined) return { ok: true, body: body as T };
    return { ok: false, error: refusalReason(body, response.status), status: response.status };
  } catch {
    return { ok: false, error: "The server did not answer.", status: 0 };
  } finally {
    requestsInFlight--;
  }
}

export class Latest {
  private newest = 0;
  start(): () => boolean {
    const mine = ++this.newest;
    return (): boolean => mine === this.newest;
  }
}

export const post = <T = Record<string, unknown>>(
  url: string,
  body: unknown,
): Promise<CallResult<T>> => request<T>(url, jsonInit("POST", body));

export type DeliveryMode = { mode?: "steer" | "follow_up"; id?: string; about?: PdfSpot };

type LobbyPick = { model: string; effort: string; mode?: Mode; place?: TaskLocation };

type LobbyImage = { mediaType: string; data: string; name?: string };

type LobbyRequest = LobbyPick &
  Omit<DeliveryMode, "mode"> & {
    kind?: DeliveryMode["mode"];
    text: string;
    chat: string;
    images?: LobbyImage[];
  };

const lobbyImage = ({ mediaType, data, name }: Pic): LobbyImage =>
  mediaType === PDF ? { mediaType, data, name } : { mediaType, data };

export const lobbyBody = (
  text: string,
  chat: string,
  pick: LobbyPick,
  images: readonly Pic[] = [],
  delivery: DeliveryMode = {},
): LobbyRequest => ({
  text,
  chat,
  ...pick,
  ...(images.length > 0 && { images: images.map(lobbyImage) }),
  ...(delivery.mode && { kind: delivery.mode }),
  ...(delivery.id && { id: delivery.id }),
  ...(delivery.about && { about: delivery.about }),
});
