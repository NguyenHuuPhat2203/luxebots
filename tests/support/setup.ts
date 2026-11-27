// Preloaded by `node --test --import ./tests/support/setup.ts`: never read the developer's real
// .luxebots (custom agents, settings) from a test. Replaces conftest.py's `_isolated_home`.
import { beforeEach } from "node:test";
import { tmpDir } from "./helpers.ts";

beforeEach(() => {
  process.env.LUXEBOTS_HOME = tmpDir();
});
