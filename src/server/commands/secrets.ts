/** /secret: the keys and tokens luxebots keeps (`core/secrets.ts`); a value is never shown, and only the web UI types one. */
import type { Secrets } from "../../core/secrets.ts";
import { type Part, partition, unavailableCommands } from "./part.ts";

const USAGE = "usage: /secret [set <name> <value> | drop <name>]";

/** `/secret` lists what is kept (names, never values); `set` keeps a value once it is checked, `drop` forgets one. Null: none here (a company server). */
export function secretCommands(secrets: Secrets | null): Part {
  if (secrets === null) return unavailableCommands(["/secret"]);
  return {
    "/secret": async (arg, { say }) => {
      const [sub, rest] = partition(arg.trim());
      if (sub === "") {
        const rows = secrets.list().map((r) => `${r.name}: ${r.set ? "set" : "not set"}`);
        return say(rows.join("\n"));
      }
      const [name, value] = partition(rest.trim());
      if (sub === "set" && name !== "" && value.trim() !== "") {
        await secrets.put(name, value.trim());
        return say(`${name} kept`);
      }
      if (sub === "drop" && name !== "" && value === "") {
        return say(secrets.drop(name) ? `${name} dropped` : `${name} was not set`);
      }
      return say(USAGE);
    },
  };
}
