import type { Secrets } from "../../core/secrets.ts";
import {
  type CommandCall,
  type Part,
  refuse,
  reply,
  type Say,
  splitFirstWord,
  unavailableCommands,
} from "./part.ts";

const USAGE: string = "usage: /secret [set <name> <value> | drop <name>]";

async function runSecretCommand(secrets: Secrets, argument: string, say: Say): Promise<boolean> {
  const [verb, rest] = splitFirstWord(argument.trim());
  if (verb === "") {
    const rows = secrets.list().map((row) => `${row.name}: ${row.set ? "set" : "not set"}`);
    return reply(say, rows.join("\n"));
  }
  const [name, value] = splitFirstWord(rest.trim());
  if (verb === "set" && name !== "" && value.trim() !== "") {
    await secrets.put(name, value.trim());
    return reply(say, `${name} kept`);
  }
  if (verb === "drop" && name !== "" && value === "") {
    return secrets.drop(name) ? reply(say, `${name} dropped`) : refuse(say, `${name} was not set`);
  }
  return refuse(say, USAGE);
}

export function secretCommands(secrets: Secrets | null): Part {
  if (secrets === null) return unavailableCommands(["/secret"]);
  return {
    "/secret": (argument: string, { say }: CommandCall): Promise<boolean> =>
      runSecretCommand(secrets, argument, say),
  };
}
