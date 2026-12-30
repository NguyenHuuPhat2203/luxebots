import type { ChannelMessage } from "../../src/core/wire.ts";

export type ChangeWrites = {
  readonly anyFile: number;
  readonly byPath: Readonly<Record<string, number>>;
};

export const NO_WRITES: ChangeWrites = { anyFile: 0, byPath: {} };

export function writesAfter(writes: ChangeWrites, message: ChannelMessage): ChangeWrites {
  const path =
    message.type === "trace" && message.kind === "diff" ? message.input?.file : undefined;
  if (path === undefined) return { ...writes, anyFile: writes.anyFile + 1 };
  const normalized = path.replaceAll("\\", "/");
  return {
    ...writes,
    byPath: { ...writes.byPath, [normalized]: (writes.byPath[normalized] ?? 0) + 1 },
  };
}

export function writeCountOf(writes: ChangeWrites, file: string): number {
  return Object.entries(writes.byPath)
    .filter(([path]) => path === file || path.endsWith(`/${file}`))
    .reduce((count, [, written]) => count + written, writes.anyFile);
}
