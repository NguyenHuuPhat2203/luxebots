import type { ChannelMessage } from "../../src/core/wire.ts";
import { relPath, resultFacts } from "./blocks.ts";
import { touches } from "./change_view.ts";

const comparable = (path: string): string => path.replaceAll("\\", "/").toLowerCase();

type Watched = { chat: string; file: string; root: string };

export function mayChangeSummary(message: ChannelMessage, { chat, file, root }: Watched): boolean {
  if (!touches(message, chat)) return false;
  if (message.type !== "trace") return true;
  const written = resultFacts(message).file;
  return written === undefined || comparable(relPath(written, root)) === comparable(file);
}
