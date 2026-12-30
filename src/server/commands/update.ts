/** /update: Claude Code's own `claude update` on the machine's install, only when a human types or clicks it. */
import type { ClaudeCli } from "../../brains/claude_cli.ts";
import type { Part } from "./part.ts";

/** `running`: how many agents work now; Windows may hold the program of a running one. */
export function updateCommands(cli: ClaudeCli, running: () => number): Part {
  return {
    "/update": async (_arg, { say }) => {
      if (running() > 0) {
        await say("an agent is working on Claude Code: update it when none is");
        return false;
      }
      await say(await cli.update());
    },
  };
}
