// How the page writes a number or a check's result: pure, no React and no DOM, so node checks it (tests/web/dock.test.ts).

/** Tokens as `950`, `1.5k`, `84k`, `1.2M`. */
export function tokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${Number((n / 1000).toFixed(1))}k`;
  return String(n);
}

/** `$0.042`, `$1.20`: three decimals under one dollar, two from there, unless `digits` fixes them. */
export const money = (usd: number, digits: 2 | 3 = usd >= 1 ? 2 : 3) => `$${usd.toFixed(digits)}`;

/** A check's result in words, never colour alone: `tests passed`, `lint failed`, `build not run` (`ok` null: it could not
 *  be run; `not run` is the server's word for no result, `verdict` in `core/flow.ts`). */
export const checkText = (c: { name: string; ok: boolean | null }) =>
  `${c.name} ${c.ok === null ? "not run" : c.ok ? "passed" : "failed"}`;
