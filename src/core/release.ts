import path from "node:path";
import { readJson } from "../std/compat.ts";
import type { LuxebotsView } from "./wire.ts";

const PACKAGE_FILE = path.resolve(import.meta.dirname, "..", "..", "package.json");

function stringField(value: unknown, field: string): string | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const found: unknown = Reflect.get(value, field);
  return typeof found === "string" ? found : null;
}

export const VERSION: string =
  stringField(readJson<unknown>(PACKAGE_FILE, null), "version") ?? "0.0.0";

const GITHUB_REPO = "NguyenHuuPhat2203/luxebots";
export const RELEASES = `https://github.com/${GITHUB_REPO}/releases`;

const HOUR_MS = 60 * 60_000;
const LOOKUP_TIMEOUT_MS = 10_000;

export function versionIn(text: string): string | null {
  return /\d+\.\d+\.\d+/.exec(text)?.[0] ?? null;
}

export function isOlderVersion(version: string, than: string): boolean {
  const [parts = [], otherParts = []] = [version, than].map((dotted) =>
    dotted.split(".").map(Number),
  );
  const differsAt: number = parts.findIndex((part, i) => part !== otherParts[i]);
  return differsAt !== -1 && Number(parts[differsAt]) < Number(otherParts[differsAt]);
}

export function hourlyLookup(
  url: string,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
): () => string | null {
  let known: string | null = null;
  let lookedAt = Number.NEGATIVE_INFINITY;
  const look = async (): Promise<void> => {
    const response: Response = await fetchFn(url, {
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (response.ok) {
      known = versionIn(await response.text()) ?? known;
    }
  };
  const keepLastAnswer = (): void => undefined;
  return (): string | null => {
    if (now() - lookedAt >= HOUR_MS) {
      lookedAt = now();
      look().catch(keepLastAnswer);
    }
    return known;
  };
}

export function luxebotsView(latest: string | null = null): LuxebotsView {
  return {
    version: VERSION,
    newer: latest !== null && isOlderVersion(VERSION, latest) ? latest : null,
    url: RELEASES,
  };
}

export function ownRelease(fetchFn: typeof fetch = fetch): () => LuxebotsView {
  const tagOnly: typeof fetch = async (
    url: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ): Promise<Response> => {
    const response: Response = await fetchFn(url, init);
    const body: unknown = response.ok ? await response.json() : null;
    return new Response(stringField(body, "tag_name") ?? "", { status: response.status });
  };
  const latest: () => string | null = hourlyLookup(
    `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`,
    tagOnly,
  );
  return (): LuxebotsView => luxebotsView(latest());
}
