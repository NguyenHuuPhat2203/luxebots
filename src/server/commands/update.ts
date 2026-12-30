import type { ClaudeCli } from "../../brains/claude_cli.ts";
import { type CommandCall, type Part, refuse, reply } from "./part.ts";

export function updateCommands(cli: ClaudeCli, running: () => number): Part {
  return {
    "/update": async (_argument: string, { say }: CommandCall): Promise<boolean> => {
      if (running() > 0)
        return refuse(say, "an agent is working on Claude Code: update it when none is");
      return reply(say, await cli.update());
    },
  };
}
