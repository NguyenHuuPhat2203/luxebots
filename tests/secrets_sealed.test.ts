import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  type KeyState,
  openSecretKey,
  PLAIN_STORE,
  SECRET_KEY_FILE,
  SECRETS_FILE,
  SecretError,
  Secrets,
} from "../src/core/secrets.ts";
import { scrubPlainCopies } from "../src/core/secrets_migration.ts";
import { accountKeyKeeper, folderKeyKeeper, type KeyKeeper } from "../src/std/seal.ts";
import { temporaryFolder } from "./support/helpers.ts";

const TOKEN: string = "ghp_a-token-that-must-not-be-on-disk";
const MASK: number = 0x5a;

const masked = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ MASK));

const sameAccount: KeyKeeper = {
  seal: async (key: Buffer): Promise<Buffer> => masked(key),
  unseal: async (sealed: Buffer): Promise<Buffer> => masked(sealed),
};

const anotherMachine: KeyKeeper = {
  seal: async (key: Buffer): Promise<Buffer> => key,
  unseal: async (): Promise<Buffer> => {
    throw new Error("the data is not for this account");
  },
};

const noKeeper: KeyKeeper = {
  seal: async (): Promise<Buffer> => {
    throw new Error("no keeper here");
  },
  unseal: async (): Promise<Buffer> => {
    throw new Error("no keeper here");
  },
};

const fileText = (home: string): string => readFileSync(path.join(home, SECRETS_FILE), "utf-8");
const keyText = (home: string): string => readFileSync(path.join(home, SECRET_KEY_FILE), "utf-8");

async function quietly<Result>(work: () => Promise<Result>): Promise<Result> {
  const said: typeof console.error = console.error;
  console.error = (): void => {};
  try {
    return await work();
  } finally {
    console.error = said;
  }
}

async function sealedHome(): Promise<{ home: string; opened: KeyState }> {
  const home: string = temporaryFolder();
  const opened: KeyState = await openSecretKey(home, sameAccount);
  Secrets.inHome(home, opened).set("github.token", TOKEN);
  return { home, opened };
}

test("test_a_value_kept_with_a_key_is_not_on_disk_in_the_clear_and_is_read_back_by_the_same_key", async () => {
  const { home, opened } = await sealedHome();
  assert.ok(opened.key);
  const onDisk: string = fileText(home);
  assert.equal(JSON.parse(onDisk).version, 2);
  assert.ok(!onDisk.includes(TOKEN));
  assert.ok(!keyText(home).includes(opened.key.toString("base64")));

  const again: KeyState = await openSecretKey(home, sameAccount);
  assert.deepEqual(again, opened);
  assert.equal(Secrets.inHome(home, again).get("github.token"), TOKEN);
});

test("test_two_starts_at_once_end_with_one_key", async () => {
  const home: string = temporaryFolder();
  const [first, second] = await Promise.all([
    openSecretKey(home, sameAccount),
    openSecretKey(home, sameAccount),
  ]);
  assert.ok(first.key);
  assert.deepEqual(second.key, first.key);
  assert.deepEqual(readdirSync(home), [SECRET_KEY_FILE]);
});

test("test_a_plain_store_is_sealed_once_when_a_key_is_given_and_keeps_its_values_and_dates", async () => {
  const home: string = temporaryFolder();
  const plain: Secrets = Secrets.inHome(home);
  plain.set("github.token", TOKEN, { verified: true });
  const before = plain.list().find((row) => row.name === "github.token");
  assert.ok(fileText(home).includes(TOKEN));
  assert.equal(plain.isSealedOnDisk, false);

  const sealed: Secrets = Secrets.inHome(home, await openSecretKey(home, sameAccount));
  assert.equal(sealed.sealAtRest(), true);
  assert.equal(sealed.sealAtRest(), false);
  assert.equal(sealed.isSealedOnDisk, true);
  assert.ok(!fileText(home).includes(TOKEN));
  assert.equal(sealed.get("github.token"), TOKEN);
  assert.deepEqual(
    sealed.list().find((row) => row.name === "github.token"),
    before,
  );
});

test("test_a_sealed_value_moved_under_another_name_or_changed_on_disk_is_not_read", async () => {
  const { home, opened } = await sealedHome();
  Secrets.inHome(home, opened).set("gitlab.token", "glpat-another-value-kept-here");

  const file: string = path.join(home, SECRETS_FILE);
  const swapped = JSON.parse(readFileSync(file, "utf-8"));
  swapped.secrets["gitlab.token"].sealed = swapped.secrets["github.token"].sealed;
  writeFileSync(file, JSON.stringify(swapped));

  const reread: Secrets = Secrets.inHome(home, opened);
  assert.equal(reread.get("github.token"), TOKEN);
  assert.equal(reread.get("gitlab.token"), null);
  assert.equal(reread.needsReset("gitlab.token"), true);
});

test("test_a_key_that_does_not_open_once_is_left_alone_and_opens_the_next_time", async () => {
  const { home, opened } = await sealedHome();
  const keyBefore: string = keyText(home);
  const storeBefore: string = fileText(home);

  const failed: KeyState = await openSecretKey(home, anotherMachine);
  assert.equal(failed.key, null);
  assert.match(failed.locked ?? "", /do not open.*Nothing was changed.*remove that file/s);
  const locked: Secrets = Secrets.inHome(home, failed);
  assert.equal(locked.get("github.token"), null);
  assert.equal(locked.needsReset("github.token"), true);
  assert.throws(() => locked.set("gitlab.token", "glpat-a-value-that-is-refused"), SecretError);
  assert.throws(() => locked.drop("github.token"), SecretError);
  assert.equal(locked.get("gitlab.token"), null);
  assert.equal(keyText(home), keyBefore);
  assert.equal(fileText(home), storeBefore);
  assert.deepEqual(readdirSync(home).sort(), [SECRETS_FILE, SECRET_KEY_FILE].sort());

  const again: KeyState = await openSecretKey(home, sameAccount);
  assert.deepEqual(again, opened);
  assert.equal(Secrets.inHome(home, again).get("github.token"), TOKEN);
});

test("test_a_home_from_another_machine_starts_over_once_its_key_file_is_removed_and_the_old_store_is_kept", async () => {
  const { home } = await sealedHome();
  const sealedBefore: string = fileText(home);
  rmSync(path.join(home, SECRET_KEY_FILE));

  const fresh: KeyState = await openSecretKey(home, sameAccount);
  assert.ok(fresh.key);
  const moved: Secrets = Secrets.inHome(home, fresh);
  assert.equal(moved.get("github.token"), null);
  assert.equal(moved.needsReset("github.token"), true);
  assert.equal(fileText(home), sealedBefore);

  moved.set("gitlab.token", "glpat-a-value-set-on-the-new-machine");
  const keptStore: string | undefined = readdirSync(home).find((name) =>
    name.startsWith(`${SECRETS_FILE}.unopened-`),
  );
  assert.ok(keptStore);
  assert.equal(readFileSync(path.join(home, keptStore), "utf-8"), sealedBefore);
  assert.equal(moved.needsReset("github.token"), true);
  assert.equal(moved.get("gitlab.token"), "glpat-a-value-set-on-the-new-machine");
});

test("test_a_system_that_keeps_no_key_leaves_the_store_as_it_was_and_a_sealed_store_is_not_written_over_blindly", async () => {
  const home: string = temporaryFolder();
  assert.deepEqual(await quietly(() => openSecretKey(home, noKeeper)), PLAIN_STORE);
  assert.deepEqual(readdirSync(home), []);
  const plain: Secrets = Secrets.inHome(home, PLAIN_STORE);
  plain.set("github.token", TOKEN);
  assert.equal(JSON.parse(fileText(home)).version, 1);
  assert.equal(plain.sealAtRest(), false);

  const sealed = await sealedHome();
  const sealedBefore: string = fileText(sealed.home);
  const keyless: Secrets = Secrets.inHome(sealed.home);
  assert.equal(keyless.get("github.token"), null);
  keyless.set("gitlab.token", "glpat-written-by-a-store-without-the-key");
  const kept: string | undefined = readdirSync(sealed.home).find((name) =>
    name.startsWith(`${SECRETS_FILE}.unopened-`),
  );
  assert.ok(kept);
  assert.equal(readFileSync(path.join(sealed.home, kept), "utf-8"), sealedBefore);
});

test("test_a_key_kept_in_a_folder_is_not_in_the_home_and_a_home_without_that_folder_stays_locked", async () => {
  const home: string = temporaryFolder();
  const keys: string = path.join(temporaryFolder(), "keys");
  const opened: KeyState = await openSecretKey(home, folderKeyKeeper(keys));
  assert.ok(opened.key);
  assert.ok(!keyText(home).includes(opened.key.toString("base64")));
  assert.deepEqual(readFileSync(path.join(keys, readdirSync(keys)[0])), opened.key);
  assert.deepEqual(await openSecretKey(home, folderKeyKeeper(keys)), opened);

  const elsewhere: KeyState = await openSecretKey(
    home,
    folderKeyKeeper(path.join(temporaryFolder(), "keys")),
  );
  assert.equal(elsewhere.key, null);
  assert.ok(elsewhere.locked);
});

test("test_windows_keeps_the_key_for_this_account_and_gives_it_back", {
  skip: process.platform !== "win32",
}, async () => {
  const keeper: KeyKeeper = accountKeyKeeper({});
  const key: Buffer = Buffer.from("0123456789abcdef0123456789abcdef", "utf-8");
  const sealed: Buffer = await keeper.seal(key);
  assert.ok(!sealed.includes(key));
  assert.deepEqual(await keeper.unseal(sealed), key);
  await assert.rejects(keeper.unseal(Buffer.from("not something Windows sealed")));
});

test("test_the_kept_keys_are_taken_out_of_the_copies_older_starts_left_and_everything_else_stays", () => {
  const home: string = temporaryFolder();
  const olderPlaces: string = path.join(home, "pre-secrets", "2026-12-01T00-00-00-000Z");
  const converted: string = path.join(home, "pre-field-names", "2026-12-31T00-00-00-000Z");
  const project: string = path.join(converted, "projects", "one");
  for (const folder of [olderPlaces, project]) mkdirSync(folder, { recursive: true });
  const cache: string = '{"refresh": "a \\"quoted\\" token"}';
  writeFileSync(path.join(olderPlaces, "anthropic_api_key"), `${TOKEN}\n`);
  writeFileSync(
    path.join(olderPlaces, ".env"),
    `GEMINI_API_KEY=${TOKEN}\nHTTPS_PROXY=http://proxy:8080\n`,
  );
  writeFileSync(
    path.join(converted, "secrets.json"),
    JSON.stringify({ version: 1, secrets: { "outlook.oauth": { value: cache } } }),
  );
  writeFileSync(path.join(project, "queue.json"), '{"text": "nothing kept here"}');
  writeFileSync(path.join(project, "events.db"), `the chats, and ${TOKEN}`);

  const kept = { "github.token": TOKEN, "outlook.oauth": cache, "telegram.token": "tg" };
  assert.equal(scrubPlainCopies(home, kept), 3);
  const moved: string = "[now encrypted in secrets.json: github.token]";
  assert.equal(readFileSync(path.join(olderPlaces, "anthropic_api_key"), "utf-8"), `${moved}\n`);
  assert.equal(
    readFileSync(path.join(olderPlaces, ".env"), "utf-8"),
    `GEMINI_API_KEY=${moved}\nHTTPS_PROXY=http://proxy:8080\n`,
  );
  const store: string = readFileSync(path.join(converted, "secrets.json"), "utf-8");
  assert.ok(!store.includes("quoted"));
  assert.match(store, /now encrypted in secrets\.json: outlook\.oauth/);
  assert.equal(
    readFileSync(path.join(project, "queue.json"), "utf-8"),
    '{"text": "nothing kept here"}',
  );
  assert.equal(readFileSync(path.join(project, "events.db"), "utf-8"), `the chats, and ${TOKEN}`);
  assert.equal(scrubPlainCopies(home, kept), 0);
});

test("test_a_broken_store_is_refused_without_quoting_what_is_in_it", () => {
  const home: string = temporaryFolder();
  writeFileSync(
    path.join(home, SECRETS_FILE),
    `{"version": 1, "secrets": {"github.token": {"value": "${TOKEN}" oops`,
  );
  assert.throws(
    () => Secrets.inHome(home),
    (error: unknown) =>
      error instanceof Error &&
      !error.message.includes("ghp_") &&
      /not readable JSON/.test(error.message),
  );
  assert.equal(existsSync(path.join(home, SECRET_KEY_FILE)), false);
});
