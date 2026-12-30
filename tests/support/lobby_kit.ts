import { tmpDir } from "./helpers.ts";

export function freshHome(): void {
  process.env.LUXEBOTS_HOME = tmpDir();
}
