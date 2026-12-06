import { tmpDir } from "./helpers.ts";

/**
 * A home of its own for what follows: `setup.ts` gives each test one, so a scenario that walks
 * several fixtures in one test calls this between them to keep one from leaving settings, memory
 * or logs to the next.
 */
export function freshHome(): void {
  process.env.LUXEBOTS_HOME = tmpDir();
}
