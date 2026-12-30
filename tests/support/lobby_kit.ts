import { temporaryFolder } from "./helpers.ts";

export function freshHome(): void {
  process.env.LUXEBOTS_HOME = temporaryFolder();
}
