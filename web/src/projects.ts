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

/** The colour of a project's tile while it is open: its own, from its path, never violet; dark letters read on every one. */
export function tint(repo: string): string {
  const hue = hash(repo) % 280;
  return `hsl(${hue < 230 ? hue : hue + 80} 52% 74%)`;
}
