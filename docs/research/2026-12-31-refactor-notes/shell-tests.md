## Done

- `tests/support/helpers.ts`: comments gone, types declared; added `eventually`, `fakeHub`, `whenAborted`, `Json`; named constants (F39 name only proposed).
- `tests/support/scripts.ts` (new): typed `ROUTE`, `SPEC`, `PLAN`, `result` (F2 for support; the kits re-export them, `hand.ts`/`writer.ts` use `ROUTE` with `effort: "low"`).
- `tests/support/setup.ts`: split into named functions, `STALE_TEMP_MS` (F45).
- `discord_kit.ts`, `slack_kit.ts`, `telegram_kit.ts`: one `fakeHub` (F16 in support); `FakeWeb`/`FakeRest` calls split, Slack answers in a table; Discord client token set on the client (F30); `OWNER_ONLY` is `OWNER_ANSWERS` (F15); duplicate `text`/`posted` merged (F29); gateway/socket wait shared (F34).
- `window_kit.ts`: `ChatWindow`, `OpenChatWindow`, `WindowOptions`; names and types.
- `hand.ts`, `writer.ts`, `fake_cli.ts`, `probes.ts`, `tui_term.ts`, `mailbox_server.ts`, `sealer.ts`, `lobby_kit.ts`: names, declared types, functions split, no comments.
- `desktop/identity.ts` (new): app ids, port, core stop budget, "listening" message (F7, F8 in desktop, F9, F46).
- `desktop/main.ts`: "Start again" appends to the log, a fresh app start still truncates it (F6); split into small functions; F47.
- `desktop/build.ts`: no module-level `packed` (F10), `APP_ID` shared, version checked (F53), F51. `identity.ts` added to the shipped files.
- `desktop/try.ts`: one DevTools port (F48), replies checked instead of cast (F50).
- `ui/vite.config.ts`: `copyPdfjsRuntimeFiles`, `DEFAULT_API_PORT`, types.
- `package.yml`, `installer.nsh`, `portable.nsi`, `.gitattributes`, `.gitignore`: comments removed; `DRIVE_ROOT_LENGTH`, `ERROR_ALREADY_EXISTS` (F55).

## For the architecture docs

`tests/support/setup.ts`
- Git in tests reads neither the system's nor the developer's config and reaches no network (a remote is a local path): a test that pushed to an https remote once sent the developer's stored GitLab credential to gitlab.com.
- Everything a test process puts in the temp folder is in one folder of its own under `lxt`; Windows keeps files of databases still open, so later runs remove folders older than an hour.

`tests/support/helpers.ts`
- `FakeAuth` uses a fresh folder: a key in the store of the folder the tests run in would make the real auth sign the subscription out. It answers from `ok` at every call, while the real one keeps its answer for 30 s.

`tests/support/fake_cli.ts`
- The fake `claude` is node itself (a `.cmd` cannot be spawned directly on Windows); `NODE_OPTIONS --require` loads the script and stops node from loading the first argument (`auth`) as a program. The option is only in that `ClaudeAuth`'s environment.

`tests/support/tui_term.ts`
- The virtual terminal covers what readline and the screen use: autowrap that waits for the next character, CR, LF with scrolling, CSI `A B C D G K J`; `m`, `h`, `l` are ignored.

`desktop` (app)
- The core runs in a process of its own so that a busy core never freezes the window. Closing the window hides it; agents and chat channels go on until Quit.
- Data is beside the program (on macOS beside `luxebots.app`, since a file inside breaks its signature); neither an update nor an uninstall touches it.
- A checkout has its own app id: the Start menu shortcut Electron writes for it goes stale with it and would blank the installed app's icon. The installed app id never changes: Windows finds the app by it and shows no notification under another name.
- `Notification.isSupported()` is called for its effect: Electron points its Start menu shortcut at this program, wherever it was moved.
- The port is 8765 because VS Code and the terminal chat look for luxebots there.
- The core gives up stopping by itself after 5 s; the app kills it 3 s after that.
- The hidden menu is what makes zoom, reload and full-screen keys work. Pages beside the chat have their own partition and never reach luxebots.
- A Mac app gets no PATH of the human's shell, so Homebrew's folders are added.
- The window's title is the page's bar; the theme colours are `--bg` and `--muted` of the page's themes.
- A downloaded file is offered under its own name (else the title is the `blob:` address).
- macOS runs a freshly downloaded app from a read-only copy (AppTranslocation), so the app refuses to start there.
- `core.ts`: Windows has no signal for a child, so the app sends a message; `SIGTERM` with no listener means nothing started yet.

`desktop` (build and packages)
- `build.ts` builds for the architecture it runs on, unsigned (macOS: ad hoc signed, which its chips ask for); everything downloaded stays in `desktop/.cache`; nothing is installed or published; Claude Code is left out (`--omit=optional`, about 370 MB). The page build needs 4 GB of heap on an 8 GB machine.
- `.cache/package.json` makes electron-builder's CommonJS tools load as such.
- `asar: false` because Node strips types only from files on disk.
- The core reads only `legacy/` and `cmaps/` of pdfjs.
- `getMakeNsisPath` is private to electron-builder and may move in an update.
- `installer.nsh`: asks where to install; per user only (it writes beside itself, which Program Files does not allow); an update goes where luxebots is; a folder with other files gets a `luxebots` subfolder; update and uninstall remove only what was installed (`installed.nsh`, written by `build.ts`); the updater's cached installer is removed. `$INSTDIR` is settled again as the next page begins, because NSIS sets it to the typed text after the leave function. A drive root is allowed, else Next is greyed with no reason.
- `portable.nsi`: unpacks once into `luxebots-portable/`; another build replaces the app and keeps the data; `portable.build` names the unpacked build and is empty during an unpack, so an interrupted one starts again; a second start while the first runs quits.
- `try.ts` starts a built package, waits for its page, takes a picture and quits it; it needs port 8765 free.

`.github/workflows/package.yml`
- Runs on changes of `main`, by hand, and on pull requests that touch packaging; publishes nothing (the packages are artifacts); a newer run of a branch cancels the one before.

`.gitattributes`
- hrstcrew fixtures are data (some with CRLF on purpose) and are never converted.

## Proposed for shared names

How a test adopts the two new helpers:
- `eventually`: `import { eventually } from "./support/helpers.ts"`, then `await eventually("the welcome is shown", () => out.includes("Welcome"), 15_000)`. It replaces each local `until` and each silent `for` poll. `hand.ts` still exports its old silent `eventually(done)` for its users; when they pass a `what`, delete it.
- `scripts.ts`: `import { PLAN, ROUTE, SPEC, result } from "./support/scripts.ts"`; a variant is a spread (`{ ...ROUTE, effort: "low" }`); delete the local copy.

| file | old | new | kind | why |
|---|---|---|---|---|
| discord_kit, slack_kit, telegram_kit | ME | OWNER_ID | constant | short; already the local name, exported as `ME` |
| discord_kit, slack_kit | dm | directMessage | function | short; same transitional export |
| discord_kit | text / telegram_kit told | sentText | function | one concept, one name |
| slack_kit | CHAN | WORK_CHANNEL | constant | abbreviation |
| slack_kit | OWNER_ONLY | OWNER_ANSWERS (from src) | constant | alias |
| slack_kit | FakeWeb.ts (computed key `SLACK_TIMESTAMP_FIELD`) | timestampOfPost | field | short; declared through a constant until `slack_chat.test.ts` is renamed |
| slack_kit, discord_kit | to (computed key `CALLS_TO`) | callsTo | method | short; same |
| the kits | bridge | slackBridge / discordBridge / telegramBridge, with an options object, object result | function | one name for three things; positional args and tuples |
| the kits | Json | typed payload builders | type | `ReturnType<typeof JSON.parse>` values are unchecked |
| telegram_kit | msg, pressing, slips | privateMessage, buttonClick, sentSlips | function | vocabulary |
| slack_kit | press, Session, lending | buttonClick, FakeSocketSession, answerSayWith | function/type | vocabulary |
| window_kit | cmd | command | method | abbreviation |
| probes | held, box, peek | heldCounts (object), outboxOf, outboxIfAny | method | tuple; unclear difference |
| helpers | ScriptedMailSource.fails | failureText | field | string used as a flag |
| helpers | NullBridge(...5 positional) / failing, clearing, noting | options object / reportFailure, clearFailure, reportNote | ctor/method | shape |
| helpers | personalApp `period` | clockPeriodSeconds | option | unit |
| helpers | WEB_OWNER_CALL, lobbyDeps, projectDeps | keep / lobbyDependencies, projectDependencies | function | abbreviation |
| writer | writerLobby(toml, memory), `orch`, `db`, GREEN, AUTO | options object, orchestrator, database, PASSING_CHECKS_TOML, AUTO_APPROVE_TOML | function/field | shape, abbreviation |
| lobby_kit.ts | file | into helpers.ts | file | one function |

## Needed elsewhere

| file | what | why |
|---|---|---|
| src/cli.ts | export `DEFAULT_PORT` and `CORE_STOP_MS` (from a leaf module), used by `desktop/identity.ts` and `ui/vite.config.ts` | port and stop budget still have a second home in `src` |
| tests of the chat apps, hand/writer users | adopt `eventually`, `scripts.ts`, `fakeHub`, `Json` | copies remain |
| src/server/chat_apps | `watchEveryMs`, `retryDelayMs`, `flushEveryMs`, a way to await the followers | F3, F4, F14, F41: `settle()` still sleeps 50 ms |
| .github/workflows/ci.yml | check, lint, test, UI build | F5; new workflow, not part of this refactor |
| ui/tsconfig.json, biome.json | include `ui/vite.config.ts` | F56 |

## New modules

| path | layer | what it holds |
|---|---|---|
| desktop/identity.ts | outside `tests/layers.test.ts` (desktop) | app ids, port, origin, core stop budget, listening message |
| tests/support/scripts.ts | test support | typed router, spec, plan and result fixtures |

## Not done

- F27 (fakes out of `src/`), F25, F26, F44, F57: other slices' or shared files.
- F28: kept the per-process cleanup list; `bench.ts` uses `tmpDir` without `setup.ts`.
- F1: `hand.ts`'s silent `eventually` kept, its callers belong to other slices.
- F52, F54, F58 (severity L): the pdfjs delete-list and the skip of `npm ci` are kept as before; SHA pinning needs the network.
- F42, F49: fixed waits kept, now named.
- F11-F13, F35-F37, F40, F43: tests outside this slice.
- `any` remains behind aliases (`Json` in helpers, mixin constructor arguments in probes): TypeScript mixins require it, and the tests read payloads deeply.
- The desktop app and packages were not started or built.
- No test of its own for `eventually`.

## Checks

From the checkout root:
- `npx tsc --noEmit -p .`: clean; `cd ui && npx tsc --noEmit`: clean; `cd desktop && npm run check`: clean.
- `npx biome check --write` on the slice's `.ts` files and the two new modules: nothing left (`ui/vite.config.ts` is outside biome's includes).
- `node tests/support/standards.ts <slice files and new modules>`: 0 comments, 0 short names.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts tests/{chat_bridge,discord_chat,slack_chat,telegram_chat,changes,conductor,lobby_developer,lobby_seats,editor_slips,connections_api,fork,pdf,trust,tui,cli,auth,status_command,secrets_migration,inbox,inbox_mailboxes,commands,slips,steering}.test.ts`: 140 pass, 0 fail.
