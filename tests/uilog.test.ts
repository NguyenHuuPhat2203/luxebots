import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { UiLog } from "../src/core/uilog.ts";
import { temporaryFolder } from "./support/helpers.ts";

test("test_the_words_of_a_cleared_chat_are_no_longer_in_the_database_files", () => {
  const folder: string = temporaryFolder();
  const log = new UiLog(path.join(folder, "state.db"));
  const marker: string = "words-that-were-deleted ".repeat(40);
  log.append("web:1", { type: "human", text: marker });
  const onDisk = (): boolean =>
    readdirSync(folder).some((file) =>
      readFileSync(path.join(folder, file)).includes("words-that-were-deleted"),
    );
  assert.ok(onDisk());
  log.clear("web:1");
  new DatabaseSync(path.join(folder, "state.db")).exec("PRAGMA wal_checkpoint(TRUNCATE)");
  assert.ok(!onDisk());
});
