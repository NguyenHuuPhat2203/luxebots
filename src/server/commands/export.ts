import { asFormat, FORMATS } from "../export.ts";
import { type CommandCall, type Part, refuse, reply, splitWords } from "./part.ts";
import { TYPE_IN_WEB_UI } from "./table.ts";

const USAGE: string = `usage: /export [${FORMATS.join("|")}] [--raw]`;
const RAW_FLAG: string = "--raw";

interface ExportChoice {
  readonly format: string;
  readonly isRaw: boolean;
}

function exportChoice(argument: string): ExportChoice | null {
  let format = "md";
  let isRaw = false;
  for (const word of splitWords(argument)) {
    if (word === RAW_FLAG) isRaw = true;
    else if (asFormat(word) !== null) format = word;
    else return null;
  }
  return { format, isRaw };
}

function runExport(
  argument: string,
  { chat, admin, via, origin = "", say }: CommandCall,
): Promise<boolean> {
  if (via !== "web") return refuse(say, `/export: ${TYPE_IN_WEB_UI}`);
  const choice = exportChoice(argument);
  if (choice === null) return refuse(say, USAGE);
  const { format, isRaw } = choice;
  if (isRaw && !admin) return refuse(say, "/export --raw is for this server's admin");
  const link = `${origin}/api/export?channel=${encodeURIComponent(chat)}&format=${format}&raw=${isRaw ? 1 : 0}`;
  return reply(
    say,
    isRaw
      ? `export with its secrets and personal data kept, for you alone: ${link}`
      : `export, redacted (this lowers the risk, it is no guarantee: read it before you share it): ${link}`,
  );
}

export function exportCommands(): Part {
  return { "/export": runExport };
}
