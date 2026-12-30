import { repoName } from "./dock.ts";
import { nameHash } from "./office/colors.ts";

export function initials(repo: string): string {
  const words = repoName(repo)
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const [first = "?", second] = words;
  const letters = second ? [...first][0] + [...second][0] : [...first].slice(0, 2).join("");
  return letters.toUpperCase();
}

const HUES = [5, 28, 85, 140, 180, 215, 335];

export function tints(repos: readonly string[]): Map<string, string> {
  const colours = new Map<string, string>();
  const taken = new Set<number>();
  for (const repo of [...repos].sort()) {
    if (taken.size === HUES.length) taken.clear();
    let i = nameHash(repo) % HUES.length;
    while (taken.has(i)) i = (i + 1) % HUES.length;
    taken.add(i);
    colours.set(repo, `hsl(${HUES[i]} 52% 74%)`);
  }
  return colours;
}
