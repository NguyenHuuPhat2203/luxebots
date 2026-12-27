/**
 * Which version runs and whether a newer one is out: luxebots' own version, two versions
 * compared, and `hourly`, a lookup that never makes its caller wait. It only looks: what a
 * newer version means, and who installs it, is up to a human.
 */
import path from "node:path";
import { readJson } from "../std/compat.ts";
import type { LuxebotsView } from "./wire.ts";

const PACKAGE = path.resolve(import.meta.dirname, "..", "..", "package.json");
/** The version of this luxebots. */
export const VERSION = readJson<{ version?: string }>(PACKAGE, {}).version ?? "0.0.0";

const REPO = "NguyenHuuPhat2203/luxebots";
export const RELEASES = `https://github.com/${REPO}/releases`;

const HOUR_MS = 60 * 60_000;
const LOOKUP_MS = 10_000;

/** The first `1.2.3` in `text`, or null. */
export function versionIn(text: string): string | null {
  return /\d+\.\d+\.\d+/.exec(text)?.[0] ?? null;
}

/** Whether version `a` comes before `b` (both `1.2.3`). */
export function older(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const at = x.findIndex((n, i) => n !== y[i]);
  return at !== -1 && x[at] < y[at];
}

/**
 * The version `url` names, looked up at most once an hour. The function it answers gives what the
 * last lookup said (null before the first) and starts the next one behind it when it is due, so
 * a page never waits for the network; a lookup that fails keeps the last answer.
 */
export function hourly(
  url: string,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
): () => string | null {
  let known: string | null = null;
  let at = Number.NEGATIVE_INFINITY;
  const look = async () => {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(LOOKUP_MS) });
    if (res.ok) known = versionIn(await res.text()) ?? known;
  };
  return () => {
    if (now() - at >= HOUR_MS) {
      at = now();
      look().catch(() => {}); // offline: asked again in an hour
    }
    return known;
  };
}

/** What the page says of luxebots itself; `latest`: the newest release's version, or null. */
export function luxebotsView(latest: string | null = null): LuxebotsView {
  return {
    version: VERSION,
    newer: latest !== null && older(VERSION, latest) ? latest : null,
    url: RELEASES,
  };
}

/** luxebots' newest release on GitHub (`v1.2.3` tags), asked hourly. */
export function ownRelease(fetchFn: typeof fetch = fetch): () => LuxebotsView {
  // the tag alone: a release's notes may name other versions before it
  const tag: typeof fetch = async (url, init) => {
    const res = await fetchFn(url, init);
    const body = res.ok ? ((await res.json()) as { tag_name?: unknown }) : {};
    return new Response(String(body.tag_name ?? ""), { status: res.status });
  };
  const latest = hourly(`https://api.github.com/repos/${REPO}/releases/latest`, tag);
  return () => luxebotsView(latest());
}
