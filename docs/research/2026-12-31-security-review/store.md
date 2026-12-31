# Slice `store` (the integrator's)

Code: `src/core/secrets.ts`, `src/std/seal.ts`, `src/core/secrets_migration.ts`, `src/cli.ts`, `src/core/home.ts`, `desktop/main.ts`, `src/server/routes/repo.ts`, `src/chat/turn_checks.ts`. Tests: `tests/secrets_sealed.test.ts`, `tests/cli.test.ts`.

## Fixed

- **The credential store is encrypted at rest** (the review's "Encryption at rest", the owner's decision of 2027-01-01).
  - `<home>/secrets.json` is format 2: `{"version": 2, "secrets": {"<name>": {"sealed", "updatedAt", "verifiedAt"}}}`. `sealed` is base64 of nonce (12 bytes), tag (16 bytes) and the value under AES-256-GCM (`node:crypto`), with the secret's name as additional data, so a value moved under another name does not open.
  - One data key of 32 random bytes per home. `<home>/secrets.key` holds it as the operating system keeps it (`KeyKeeper` of `std/seal.ts`, `accountKeyKeeper`):
    - Windows: DPAPI for the current account, through PowerShell with the key on stdin (`Protect` / `Unprotect`).
    - macOS and Linux: `secrets.key` holds only an id; the key is the file `~/.config/luxebots/keys/<id>` (mode 0600, folder 0700).
    - `LUXEBOTS_KEYS=<folder>` picks that folder on every system (a headless server; the tests set it).
  - `openSecretKey(dir, keeper)` opens or makes the key; `Secrets.inHome(dir, key)` reads format 1 and 2 and writes format 2 when it has a key, format 1 without one. `sealAtRest()` converts a plain store once.
  - `cli.ts`: the key is asked for as the first thing after the home is sealed (`secretsOnce`), and awaited beside the load of the composition, so a start of the app does not wait for PowerShell (about 450 ms here) on top of its own load. `luxebots secret` waits for it. A terminal chat that joins a running app never waits for it.
  - Tests: `test_a_value_kept_with_a_key_is_not_on_disk_in_the_clear_and_is_read_back_by_the_same_key`, `test_a_plain_store_is_sealed_once_when_a_key_is_given_and_keeps_its_values_and_dates`, `test_a_sealed_value_moved_under_another_name_or_changed_on_disk_is_not_read`, `test_windows_keeps_the_key_for_this_account_and_gives_it_back`, `test_a_key_kept_in_a_folder_is_not_in_the_home_and_a_home_without_that_folder_opens_nothing`.
- **What it protects against, and what not.** A copied home, a copied portable folder, a backup of it, a synced folder, another account reading the files: the values do not open. A process of the same account, or a shell command an agent runs, can ask the system for the key as luxebots does: approvals stay the guard there.
- **A home moved to another machine or account** opens no value. Nothing is lost by that: the key file is kept as `secrets.key.unreadable-<time>`, a new key is made, each value that did not open shows as "needs to be set again" (`needsReset`), and the first write keeps the old store as `secrets.json.unopened-<time>`. Test `test_a_home_copied_to_another_machine_opens_no_value_says_which_need_setting_again_and_loses_nothing`.
- **A system that keeps no key** (PowerShell missing, the key folder not writable): the store stays as it was, in plain text, and stderr says so once. Test `test_a_system_that_keeps_no_key_leaves_the_store_as_it_was_and_a_sealed_store_is_not_written_over_blindly`.
- **STORE-5**: once the store is sealed, the plain copies older starts left are removed at each start (`dropPlainCopies`): `<home>/pre-secrets/` whole, and `secrets.json`, `git.json`, `inbox.json`, `routines.json` under `<home>/pre-field-names/` (the copies of the databases stay). stderr says how many. A rollback to a version before this one therefore brings no key back: they are set again. Test `test_the_plain_copies_older_starts_left_are_removed_and_the_copies_of_the_chats_stay`, and the start test in `tests/cli.test.ts`.
- **STORE-11**: a `secrets.json` that is not JSON is refused without the parser's text (which quotes the file). Test `test_a_broken_store_is_refused_without_quoting_what_is_in_it`.
- **STORE-3, PAGE-5 (the data half)**: the desktop app seals its whole data folder (`data/`: the home, the window's profile with the web tab's cookies, the log, `workspaces/`) with `sealFolder` before anything is written there.
- **Sealing costs a start only once**: on Windows `sealFolder` first reads the folder's rights (about 35 ms) and writes them only when they are not the three entries it sets (the write walks every file: 211 ms for 2,000 files here, and it was paid at every start before).
- **EDGE-2 / BOX-6, the wiring**: the Git pane's `GET /api/repo` and the uncommitted diff answer 409 with the reason when the repo's own git config would run a program; the checks at the end of a turn say once why git is not read there.

## Left open

- macOS Keychain and Linux `secret-tool` as keepers: the key file under `~/.config/luxebots/keys/` does not survive a copy of the whole user profile. Not built because neither could be tried here.
- The mail in `inbox.db`, the chats in `events.db`, the memory in `memory.db` and Claude Code's own files in `<home>/claude/` are not encrypted by luxebots (search needs the text; `claude/` is not ours). The guide should recommend the system's disk encryption (BitLocker, FileVault, LUKS).
- STORE-4: the web tab's cookies are stored by Electron without its cookie-encryption fuse; it needs a packaged build to try, with the keychain prompt on an unsigned macOS app.
- PAGE-5 (the program half), PAGE-6, PAGE-7: another account that may write to the folder the app is installed or unpacked in can replace the program; the unpacker starts a `luxebots.exe` already beside it; Electron's debugging switches stay on. The installer was not changed (it cannot be run here).
- EDGE-4 (its first fix), EDGE-5: a personal install asks no key on `127.0.0.1`, so another account of the same machine can use it as the owner, and the terminal chat trusts what answers on the port. The owner decided on 2027-01-01 to do this later, as its own change (the page opened in a browser and VS Code would then need the key).
- `repo/shadow.ts`: the snapshot's `add -A` can run the filter of a nested repo or submodule; it runs only around a shell command that was already allowed.
- `npm audit` (2027-01-01): `vite` 6.4.5 (the development server; not in the app), `dompurify` 3.4.17 through `monaco-editor` and `mermaid`, `cross-spawn` and `hono` through `@modelcontextprotocol/sdk`, `tar` and others through `electron-builder` (build time only). No package was changed: the owner is asked first.

## Docs to change

- `docs/architecture/auth-and-settings.md`, "Every credential luxebots keeps is in one file": the file is encrypted (format 2, AES-256-GCM, a data key the system keeps: DPAPI on Windows, a key file outside the home elsewhere, `LUXEBOTS_KEYS`); what it protects against and what not; a moved home; a system without a keeper; the plain copies are removed; "Nothing seals any more" is no longer true (`std/seal.ts` has `accountKeyKeeper`, `folderKeyKeeper`, and still `unseal` for the migration). The rollback sentence in "Migration" and in `CLAUDE.md` ("a rollback is putting them back and running the previous version") is no longer true for keys.
- `docs/architecture/core.md`: the state-on-disk list gains `secrets.key`; `secrets.json` is "every key and token, encrypted". The line on `src/core/secrets.ts`.
- `CLAUDE.md`: the lines of `core/secrets.ts` ("not encrypted yet"), `std/seal.ts` ("unseal only … nothing seals any more"), `core/home.ts` (`sealFolder`), the Run section's Credentials line.
- `docs/guide.html`: keys are encrypted; a portable folder moved to another computer or account asks for its keys again; the older plain copies are removed; disk encryption is recommended for the chats and the mail.
- `docs/architecture/inbox.md`: "encryption is deferred" now holds only for the mail text; the tokens are in the encrypted store.
- `docs/diagrams/state-on-disk.html` if it names `secrets.json` as plain.

## Second round (after two reviews of the diff)

What the sections above say differently now:

- **A key that does not open is left alone.** `openSecretKey` returns a `KeyState` (`{ key, locked }`). When `<home>/secrets.key` exists and the system does not open it (another machine or account, PowerShell blocked or timed out after 30 s, an empty file), nothing is renamed or replaced: the state is `locked` with the reason, stderr says it once, every sealed value reads as "needs to be set again", and every write of the store (`set`, `drop`, `rename`, `markUnreadable`) is refused with that reason. A later start in which the key opens reads everything again. Only a human starts over: removing `secrets.key` makes the next start create a new key; the first write then keeps the old store as `secrets.json.unopened-<time>`. Tests `test_a_key_that_does_not_open_once_is_left_alone_and_opens_the_next_time`, `test_a_home_from_another_machine_starts_over_once_its_key_file_is_removed_and_the_old_store_is_kept`. (This replaces the earlier "kept as `secrets.key.unreadable-<time>`, a new key is made".)
- **Two first starts at once end with one key**: the new key is published with a hard link that fails when a key is already there (falling back to an exclusive create where the disk has no links). Test `test_two_starts_at_once_end_with_one_key`.
- **A command beside a running app does not seal under it.** While a live record of another process exists and the store on disk is not sealed yet, the command works on the plain store (`keyStateFor` in `cli.ts`), so a server of the version before this one keeps reading it. The store is sealed at the first start that is alone. Test `test_a_command_beside_a_running_app_leaves_a_plain_store_plain_and_seals_it_once_alone`.
- **The older plain copies are not deleted any more; the keys are taken out of them** (`scrubPlainCopies`, STORE-5): in every file under `<home>/pre-secrets/` and `<home>/pre-field-names/` (databases and files over 4 MB left alone) each value the store keeps, as written and as JSON text, is replaced with `[now encrypted in secrets.json: <name>]`. Other lines of those files stay (a proxy setting in an old `.env`). It runs at the start that seals the store and at a start whose migration moved or renamed something. stderr says how many files. Test `test_the_kept_keys_are_taken_out_of_the_copies_older_starts_left_and_everything_else_stays`.
- **An unreachable project does not stop the start**: a listed project on a share that is gone stays listed (`isListedBesideHome` in `server/projects.ts`; `resolveReal` treats a path it cannot read as no link). Test `test_a_listed_project_on_a_share_that_is_gone_stays_listed_and_stops_nothing`.
- **The home check is remembered per folder** (`isPrivateToHome`: the verdict is kept while the folder is the same folder, at most 2,000 of them), so a request costs one `stat` for it.
- **The page's policy allows connections to `https://cdn.plot.ly`** beside the app itself: Plotly fetches country outlines for a geographic chart from there, and without it such a chart drew nothing. The address is Plotly's own setting, not the figure's.
- **A write of a skill, an agent or a command file of `.claude/` waits for a human as a command does** (`CLAUDE_SETTINGS_PATH` in `core/domain.ts`), like the two settings files: their front matter can carry hooks.

## Docs to change (second round)

- `docs/architecture/auth-and-settings.md`, `docs/guide.html`, `docs/research/2026-12-31-security-review.md`, `CLAUDE.md`: a moved home is locked, not re-keyed; how to start over; the older copies are scrubbed, not removed; a command beside a running app.
- `docs/architecture/web-ui.md`: `connect-src` names `https://cdn.plot.ly`; a geographic chart draws, a tile map does not.
- `docs/architecture/agents.md`: the `.claude/` files whose write waits.
