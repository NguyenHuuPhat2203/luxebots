import { type Buffer, type MonacoModule, withLfEndings } from "./editor_buffers.ts";

export const textOf = (kit: MonacoModule, buffer: Buffer): string =>
  withLfEndings(buffer.model.getValue(kit.editor.EndOfLinePreference.LF, true));
