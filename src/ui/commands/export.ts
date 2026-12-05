/** /export: the chat's log as a file; here it is the link to download it (the terminal chat saves the file itself). */
import { asFormat, FORMATS } from "../export.ts";
import { type Part, words } from "./part.ts";
import { ROUTE } from "./table.ts";

const USAGE = `usage: /export [${FORMATS.join("|")}] [--raw]`;

export function exportCommands(): Part {
  return {
    "/export": async (arg, { chat, admin, via, origin = "", say }) => {
      // a file has nowhere to go from an editor or a chat app, and `--raw` there would be a guest's
      if (via !== "web") return say(`/export: ${ROUTE}`);
      let format = "md";
      let raw = false;
      for (const word of words(arg)) {
        if (word === "--raw") raw = true;
        else if (asFormat(word) !== null) format = word;
        else return say(USAGE);
      }
      if (raw && !admin) return say("/export --raw is for this server's admin");
      const link = `${origin}/api/export?channel=${encodeURIComponent(chat)}&format=${format}&raw=${raw ? 1 : 0}`;
      await say(
        raw
          ? `export with its secrets and personal data kept, for you alone: ${link}`
          : `export, redacted (this lowers the risk, it is no guarantee: read it before you share it): ${link}`,
      );
    },
  };
}
