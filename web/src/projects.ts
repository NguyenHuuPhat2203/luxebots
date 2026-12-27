// What the project rail shows of a project: pure, no React and no DOM, so node checks it (tests/web/projects.test.ts).
import { repoName } from "./dock.ts";
import { hash } from "./office/colors.ts";

/** Two letters for a project's tile: the first of its first two words (`shop-web` SW, `myApp` MA), else of its one word. */
export function initials(repo: string): string {
  const words = repoName(repo)
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const [a = "?", b] = words;
  return (b ? [...a][0] + [...b][0] : [...a].slice(0, 2).join("")).toUpperCase();
}

/** The hues of the projects' squares, far enough apart to tell at a glance: no violet, and no gold (the human's). */
const HUES = [5, 28, 85, 140, 180, 215, 335];

/** The colour of each project's square, by its path: no two share one while there are hues left. It starts from the path's
 *  own hash, so a project mostly keeps its colour when others come or go; dark letters read on every one. */
export function tints(repos: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<number>();
  for (const repo of [...repos].sort()) {
    if (taken.size === HUES.length) taken.clear();
    let i = hash(repo) % HUES.length;
    while (taken.has(i)) i = (i + 1) % HUES.length;
    taken.add(i);
    out.set(repo, `hsl(${HUES[i]} 52% 74%)`);
  }
  return out;
}
