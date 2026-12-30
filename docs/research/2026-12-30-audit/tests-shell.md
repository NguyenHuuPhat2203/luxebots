# Audit: tests-shell

Scope read in full: `tests/support/*` (setup, helpers, hand, writer, probes, fake_cli, sealer, lobby_kit, mailbox_server, telegram_kit, discord_kit, slack_kit, window_kit, tui_term; `tests/support/bench.ts` is untracked, written after the checkout, and left out), `desktop/` (main.ts, core.ts, build.ts, try.ts, preload.cjs, installer.nsh, portable.nsi, package.json, tsconfig.json), `.github/workflows/package.yml`, `package.json`, `tsconfig.json`, `biome.json`, `ui/package.json`, `ui/vite.config.ts`, `ui/tsconfig.json`.
Tests sampled (26): the largest ten (tui, slack_chat, orchestrator_git, claude, discord_chat, git_host, memory, trace, chat_bridge, lines), plus aio, secrets_reload, diagrams, layers, widgets, approvals, server_routes, telegram_chat, cli_brain, jobs, conductor, cli, proc, home, ui/feed, ui/sending, ui/types, ui/director, ui/pointing. Grep sweeps covered all 181 test files for sleeps, timers, copied fixtures, casts and reads of source text.

## Summary
- The suite isolates well: a home per test, git that cannot reach a credential or the network, and no network at all. The helpers are copied instead of shared, though: `ROUTE` sits in 27 files, `SPEC` in 24, a poll helper `until` in 10 (three signatures, budgets from 2 to 20 s, one of them gives up silently), a git exec helper in 12, a `Hub` fake in 5 and a Telegram bot fake in 4.
- Speed and flakiness come from waits on real time that copy the source's own intervals: `sleep(650)` ×8 for a 500 ms watch, `sleep(2300)` ×2 for a 2 s retry, `sleep(1300)` for a 1 s flush, `settle()`'s `sleep(50)` ×91, and `esc()`'s 80 ms on each of about 42 terminal rigs in one serial file.
- Names are terse and often misleading: a Slack bridge is called `dc` and its web API `rest`, plus `p`, `tg`, `r`, `c`, `e`, `t`, `n`, `q` and `g`. Kits return positional tuples. 1052 `{}` blocks inside 719 tests turn one test into five scenarios, and 71 hand-written home resets copy what `freshHome()` and `setup.ts` already do.
- No test reads comments or JSDoc of a source file (none compares CLAUDE.md to JSDoc). Three tests read source text and survive stripping. One test depends on `/* npm test */` written inside a string literal, and many glob strings contain `/*` and `**/`: the stripping tool has to work on tokens.
- Desktop: the security posture is sound (fenced webviews, permission handlers, single instance). Bugs found: "Start again" truncates the crash log it just named; the app id is written twice and port 8765 four times; the stop budget's relation to the core's 5 s exists only as a comment; `build.ts` has temporal coupling through `packed`.
- No CI workflow runs `check`, `lint` or `npm test`. `package.yml` only builds the packages.

## Scores
- naming: 2.0. `dc`/`rest` name the Slack bridge and web API, `p`/`tg`/`r`/`c`/`g`/`q`/`f` are everywhere, and the kits use `make`, `n`, `Win`, `o`, `diff`.
- function shape: 2.5. Scenario tests hold 3–7 independent blocks, kits return tuples, there is a flag argument (`reachDoneGate(withGit)`), and `chatEnv(toml, memory)` takes positional arguments and returns a 12-field bag.
- types: 2.5. `type Json = Record<string, any>` is copied 16 times, there are 57 `as unknown as` casts, the `ROUTE`/`SPEC`/`PLAN` fixtures are untyped, and the kits' return types are inferred. `desktop/try.ts` uses an unchecked `as T`, and in `build.ts` `version` is `unknown`.
- clean code: 2.0. Large-scale duplication of fixtures, polls, git helpers, hubs and bot fakes; fixed sleeps; poll loops that time out silently; an identical function pair in `discord_kit.ts`.
- architecture: 3.0. The layers and diagrams tests are good. But no CI runs them, the test doubles live in `src/` and ship in the desktop package, and port, app id and stop budget each have more than one source of truth.
- OOP and SOLID: 3.0. The `probes.ts` mixin and the fakes that `implements` the port interfaces are right. 17 `FakeBrain` subclasses repeat the same routing preamble. `Object.create` client fakes are inconsistent between Discord and Slack.
- patterns: 3.0. `window_kit` (one contract over three windows) is the right pattern but underused: 5 scenario pairs are still duplicated between `slack_chat` and `discord_chat`.
- performance: 2.5. Waits on real time copied from source intervals, about 4.5 s of `settle` sleeps, a 1918-line serial file with 42 server rigs, a 5-minute per-test timeout, and a double cleanup of temp folders at each process exit.

## Systematic problems
1. **Copied script fixtures.** `ROUTE` in 27 files, `SPEC` in 24, `PLAN` in 9, `result()` in 13, and 17 `FakeBrain` subclasses repeat `if (!request.claude_code) return …ROUTE`. Examples: `tests/tui.test.ts:39`, `tests/support/hand.ts:14`, `tests/support/writer.ts:18` (plus `telegram_kit.ts:18`, `discord_kit.ts:21`, `slack_kit.ts:22`). Fix: one `tests/support/scripts.ts` holding a typed `ROUTE` (built with `newRoute` from `src/agents/lobby_agents.ts`), `SPEC satisfies Spec`, `PLAN`, `result()`, and a `RoutedBrain extends FakeBrain` whose subclasses implement only the developer turn.
2. **Poll helpers.** 10 `until` definitions: `support/hand.ts:106` (gives up silently after 2 s), `conductor.test.ts:33`, `tui.test.ts:350`, `auth.test.ts:24`, `flows_switch.test.ts:311`, `meter.test.ts:82`, `orchestrator_lifecycle.test.ts:291`, `queue.test.ts:97`, `slack_bot.test.ts:64`, `discord.test.ts:47`. On top come 16 inline `for (i < N && !cond) await sleep(10)` loops, several with no assertion after them (`cli.test.ts:474`, `cli.test.ts:506`, `secrets_reload.test.ts:37`). Fix: one `eventually(what: string, condition: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void>` in `helpers.ts` that calls `assert.fail(what)` when time runs out; delete every copy.
3. **Fixed sleeps that copy a source interval.** 8× `sleep(650)` for the 500 ms watch (`slack_chat.ts:192`, `discord_chat.ts:201`), 2× `sleep(2300)` for the 2000 ms retry, `sleep(1300)` for `FLUSH_EVERY_MS = 1000`, `settle()`'s `sleep(50)` ×91. Examples: `tests/slack_chat.test.ts:923`, `tests/discord_chat.test.ts:920`, `tests/telegram_chat.test.ts:157`. Fix: the bridges take `watchEveryMs`, `retryDelayMs` and `flushEveryMs` in their options, as they already take `clock`; tests pass small values and await `eventually` or a drain probe.
4. **Terse and misleading names.** At least 76 `const [dc, rest] =` / `const p = repoProject` sites, plus `t`, `r`, `g`, `f`, `q`, `kb`, `tg`, `e`, `n`. Examples: `tests/support/window_kit.ts:66` (`dc` is a Slack probe, `rest` a Slack web API), `tests/memory.test.ts:42` (`q`), `tests/support/tui_term.ts:18` (`r`, `c`). Fix: name the role (`slackBridge`, `slackWeb`, `project`, `chat`, `memory`, `row`, `column`); one-letter names only for an index or a one-expression lambda.
5. **One test holds many scenarios, and the home is reset by hand.** 1052 `{}` blocks in 719 tests. 71× `process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own` (45 in `tui.test.ts`, 26 in `cli.test.ts`), although `freshHome()` exists (290 uses) and `setup.ts:46` gives each test a home. Examples: `tests/tui.test.ts:454`, `tests/cli.test.ts:170`, `tests/slack_chat.test.ts:54`. Fix (the owner's rule 4 over standards §7 "no subtests"): one `test()` per block, which also gets its fresh home for free. If the blocks stay, call `freshHome()`.
6. **Untyped JSON and casts.** 16 copies of `type Json = Record<string, any>`, each with its own `biome-ignore`, and 57 `as unknown as`. Examples: `tests/lines.test.ts:18`, `tests/support/slack_kit.ts:16`, `tests/slack_chat.test.ts:406`. Fix: one exported `Json` in `tests/support/helpers.ts`, typed builders for the repeated fakes (`fakeTurn(): Out["turn"]`, SDK message builders shared by `claude.test.ts` and `trace.test.ts`), and `satisfies` on fixtures.
7. **Copied infrastructure fakes.** A git exec helper in 12 files (several pass `-c user.name … user.email`, which `setup.ts:39` already sets), a `Hub` fake in 5 (`telegram_kit.ts:88`, `discord_kit.ts:174`, `slack_kit.ts:226`, `chat_bridge.test.ts:21`, `discord_chat.test.ts:47`), a Telegram `BotApi` fake in 4, `freePort` in 2, a stdout capture in 5 places of `tui.test.ts`. Fix: `git()`, `fakeHub()`, `capture()` and `freePort()` in `helpers.ts`, and `FakeBot` used everywhere.
8. **Duplicated cross-window scenarios.** 5 scenario pairs exist in both `slack_chat.test.ts` and `discord_chat.test.ts`: live-message edit rate, reject reason for a withdrawn slip, report to the DM, session drop and reconnect, refused token not retried. Example: `tests/slack_chat.test.ts:899` vs `tests/discord_chat.test.ts:852`. Fix: move them into `chat_bridge.test.ts`, looped over `WINDOWS`, adding what is missing to `Win`.

## Findings
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| F1 | tests/support/hand.ts:106 | clean code | H | `until` gives up silently after 100×20 ms; the test then fails later on an unrelated assert, or passes while the condition never held. Nine other `until` copies take different argument orders and budgets | one `eventually(what, condition, timeoutMs)` in helpers.ts that calls `assert.fail(what)`; delete all copies |
| F2 | tests/tui.test.ts:39 | clean code | H | `ROUTE` is copied in 27 files, `SPEC` in 24, `PLAN` in 9, `result` in 13; a schema change in src means 27 edits, and the untyped copies still compile | `tests/support/scripts.ts` holding `ROUTE = newRoute({...})`, `SPEC satisfies Spec`, `PLAN`, `result()` |
| F3 | tests/slack_chat.test.ts:923 | performance | H | `sleep(650)` ×4, `sleep(100)` and `sleep(2300)` (lines 923–966) copy `slack_chat.ts:192` (watch every 500 ms) and `:179` (retry after 2000 ms): about 5 s of real time, and flaky on a loaded runner | add `watchEveryMs`/`retryDelayMs` to `SlackChat` options (as `clock` already is); the test passes 5/10 ms and uses `eventually` |
| F4 | tests/discord_chat.test.ts:873 | performance | H | the same as F3 for Discord (`sleep(650)` at 873, 876, 896, 899; `sleep(100)` at 916; `sleep(2300)` at 920), copying `discord_chat.ts:201` and `:184` | the same options on `DiscordChat` |
| F5 | .github/workflows/package.yml:387 | architecture | M | the only workflow builds packages; nothing runs `npm run check`, `npm run lint`, `npm test` or the UI build on a PR or on main, although standards mark these rules "[tool]" | add `ci.yml`: `npm ci`, `npm run check`, `npm run lint`, `npm test`, then `cd ui && npm ci && npm run build` |
| F6 | desktop/main.ts:137 | correctness | M | `createWriteStream(LOG)` truncates the log; after a crash, "Start again" (main.ts:123) erases the log that the dialog just told the human to read | `createWriteStream(LOG, { flags: "a" })`, or rename the old file to `luxebots.previous.log` first |
| F7 | desktop/main.ts:29 | architecture | M | the packaged app id `dev.luxebots.app` is written here and again in `desktop/build.ts:106`; if the two drift apart, Windows notifications stop silently | one `APP_ID` constant imported by both (a side-effect-free module in desktop/) |
| F8 | desktop/main.ts:30 | architecture | M | port 8765 is defined in four places: `src/cli.ts:424`, `desktop/main.ts:30`, `desktop/try.ts:11`, `ui/vite.config.ts:115` | one exported `DEFAULT_PORT` in a leaf module with no imports, used by all four |
| F9 | desktop/main.ts:42 | clean code | M | `STOP_MS = 8000` must exceed the core's own stop budget (`src/cli.ts:805`, `ms = 5000`); only a comment says so | export `CORE_STOP_MS` from that leaf module; `STOP_MS = CORE_STOP_MS + KILL_MARGIN_MS` |
| F10 | desktop/build.ts:101 | clean code | M | module-level `let packed` is set inside `afterPack` and read later by `zipMac` and `portableExe` (temporal coupling) | capture `appOutDir` into a const after `await build()` and pass it to both functions as a parameter |
| F11 | tests/tui.test.ts:454 | function shape | M | 45 hand-written `LUXEBOTS_HOME = tmpDir()` resets in blocks merged into one test (26 more at cli.test.ts:170 and after); a failing first block skips the rest | one `test()` per block (setup.ts gives each a home); at minimum `freshHome()` |
| F12 | tests/tui.test.ts:1642 | OOP | M | `Reflect.get(server.project.channels, "subs")` (also :1702) reads a private field by its string name | wait for the client's own `reconnected` signal on screen, or give `Channels` a `subscriberCount()` query |
| F13 | tests/slack_chat.test.ts:899 | patterns | M | 5 scenarios are duplicated with discord_chat.test.ts (:852 and others), although window_kit exists to share them | move them into chat_bridge.test.ts over `WINDOWS`; add `run(signal)`, `session()` and `failSends()` to `Win` |
| F14 | tests/support/telegram_kit.ts:109 | performance | M | `settle()` sleeps 50 ms (also `discord_kit.ts:203`, `slack_kit.ts:257`), called 91 times: about 4.5 s, and still a race | a `drained()` probe in probes.ts that awaits the follower queue being empty (as `SlackProbe.settled` does for envelopes) |
| F15 | tests/support/discord_kit.ts:253 | clean code | M | `OWNER_ONLY` re-types the message that src exports as `OWNER_ANSWERS` (`src/ui/chat_apps/chat_bridge.ts:59`); also at slack_kit.ts:313 | import `OWNER_ANSWERS` |
| F16 | tests/support/telegram_kit.ts:88 | clean code | M | 5 `Hub` fakes (also discord_kit.ts:174, slack_kit.ts:226, chat_bridge.test.ts:21, discord_chat.test.ts:47) | `fakeHub(project?: Project, command?: Hub["command"]): Hub` in helpers.ts |
| F17 | tests/conductor.test.ts:40 | clean code | M | a git exec helper in 12 files with different trimming and stdio, several passing `-c user.*` that setup.ts:39 already sets | `git(cwd: string, ...args: string[]): string` in helpers.ts |
| F18 | tests/lines.test.ts:18 | types | M | `type Json = Record<string, any>` copied 16 times with 16 `biome-ignore` lines | one exported `Json` in helpers.ts; delete the copies |
| F19 | tests/slack_chat.test.ts:406 | types | M | `{ done, abort } as unknown as Out["turn"]` (×4 here, more in discord_chat.test.ts) builds a fake turn that is not of its type | `fakeTurn(onAbort: () => void): Out["turn"]` in probes.ts, built on `spawn` from `std/aio.ts` |
| F20 | tests/support/discord_kit.ts:155 | function shape | M | `bridge(dir, p, allow, clock?, owner?)` puts a positional owner after an optional clock, which forces `undefined` at window_kit.ts:122; it returns a 3-tuple | `discordBridge({ dir, project, allow, clock, owner })` returning `{ bridge, rest, gateway }`; the same for telegram and slack |
| F21 | tests/support/writer.ts:112 | function shape | M | `chatEnv(toml = "", memory = null)` takes positional arguments and returns 12 untyped fields | `writerLobby({ checksToml, memory }): WriterLobby` with a declared interface |
| F22 | tests/support/hand.ts:57 | OOP | M | 17 `FakeBrain` subclasses (also writer.ts:87, tui.test.ts:63) start with the same router answer | `RoutedBrain extends FakeBrain` in support: `run` answers the router, subclasses implement `developerTurn()` |
| F23 | tests/jobs.test.ts:88 | clean code | M | the fixture `"/* npm test */ process.stdout.write(...)"` relies on comment text inside a string literal; a comment stripper that does not work on tokens breaks it, and the many glob strings with `/*` or `**/` (claude.test.ts:253, flow.test.ts:67) | write the fixture as `"const run = 'npm test'; process.stdout.write(...)"`; run the stripper with a TS tokenizer and the suite right after |
| F24 | tests/cli.test.ts:474 | clean code | M | `for (i < 1500 && !cond) await sleep(10)` with no assertion after it (also :506, secrets_reload.test.ts:37,42, tui.test.ts:1385) | `await eventually("the welcome", () => ...)` |
| F25 | tsconfig.json:35 | types | M | `noImplicitOverride`, `noUnusedLocals`, `noUnusedParameters` and `noUncheckedIndexedAccess` are off; the code already writes `override` and relies on unchecked indexing (`tui_term.ts:40`) | turn on the first three now; `noUncheckedIndexedAccess` area by area |
| F26 | biome.json:70 | architecture | L | the `recommended` preset alone does not enforce the owner's rules (non-null `!`, naming) | enable `style/noNonNullAssertion` and `style/useNamingConvention` as errors |
| F27 | src/brains/brain.ts:167 | architecture | L | test doubles `FakeBrain`, `FakeGitHost` (git_host.ts:962), `FakeHumans` (ports.ts:35) and `FakeChatHumans` (humans.ts:28) are exported from src and shipped in the desktop package (`desktop/build.ts:59` copies `src`) | move them to `tests/support/` |
| F28 | tests/support/helpers.ts:46 | performance | L | `made` plus its exit handler removes each temp dir one by one, and then setup.ts:24 removes the whole per-process folder that holds them all: work done twice at every exit | delete lines 46–56; `tmpDir()` only calls `mkdtempSync` |
| F29 | tests/support/discord_kit.ts:254 | clean code | L | `text()` and `posted()` (:246) are the same function | delete `text`; window_kit.ts:173 uses `posted` |
| F30 | tests/support/discord_kit.ts:58 | correctness | L | `make` sets `token` on the shared base before `Object.create`, so a client made earlier reads a newer token; slack_kit.ts:70 sets it on the client | `const client = Object.create(this); client.token = token; return client;` |
| F31 | tests/support/hand.ts:45 | types | L | `told: (string \| null)[]`, where null means "ran" and a text means "denied"; only a comment says so | `type ToolOutcome = { ran: true } \| { denied: string }` |
| F32 | tests/support/probes.ts:51 | function shape | L | `held(): [number, number]` | `heldCounts(): { slipMessages: number; answeredKeys: number }` |
| F33 | tests/support/helpers.ts:194 | clean code | L | 4 Telegram `BotApi` fakes (helpers.ts:194, telegram_kit.ts:44, secrets_reload.test.ts:13, commands.test.ts:47) | use `FakeBot` from telegram_kit everywhere |
| F34 | tests/support/discord_kit.ts:137 | clean code | L | the gateway's `run` body is the same as slack_kit.ts:189 (wait for the abort, count the close) | `untilAborted(signal)` in support, or `abortable(never, signal)` from aio |
| F35 | tests/tui.test.ts:294 | clean code | L | `printed` and `printVia` (:330) differ only in who builds the server; the stdout/stderr capture is repeated again at :1517, :1563, :1588 | `capture(): { stream: PassThrough; text(): string }` and one `printMode(server, text)` |
| F36 | tests/tui.test.ts:243 | clean code | L | `flaky` copies `startServer` (helpers.ts:136) in order to put a gate in front | `startServer(app, { intercept?: (req, res) => boolean })` |
| F37 | tests/orchestrator_git.test.ts:50 | function shape | L | `reachDoneGate(withGit: boolean)` is a flag argument | `reachDoneGate(git: GitTarget \| null)`, or two named functions |
| F38 | tests/support/lobby_kit.ts:8 | naming | L | a file named `lobby_kit` holds only `freshHome` | move it into helpers.ts and delete the file |
| F39 | tests/support/helpers.ts:238 | naming | L | `period?: number` carries a unit (seconds) that its name does not show; tests pass `0.05` and `0.02` | `clockPeriodSeconds` |
| F40 | tests/approvals.test.ts:285 | performance | L | `sleep(1000)` plus a real 0.3 s idle limit and 0.6 s total limit; the third case of the same test already injects a clock | use the injected clock in all three cases |
| F41 | tests/telegram_chat.test.ts:157 | performance | L | `sleep(1300)` copies `FLUSH_EVERY_MS = 1000` (`src/ui/chat_apps/outbox.ts:24`) | resolve a promise from the stuck `sendMessage` and await it |
| F42 | tests/support/tui_term.ts:134 | performance | L | `esc()` sleeps 80 ms, and every rig `close()` calls it (about 42 rigs, run serially) | wait for the screen to change after ESC (`eventually`), or import the decoder's escape timeout from src/ui/tui |
| F43 | tests/tui.test.ts:1 | performance | M | 1918 lines and about 42 server-plus-chat rigs run serially in one file; `node --test` parallelizes only across files | split it into 4 files (keys and composer, slips, reconnect, print mode) |
| F44 | package.json:15 | performance | L | `--test-timeout=300000`: a hung test holds the run for 5 minutes | 60 000 ms globally; the few child-process tests set `{ timeout }` themselves |
| F45 | tests/support/setup.ts:16 | clean code | L | magic `3_600_000`; `all`, `own` and `old` name nothing | `STALE_TEMP_MS = 60 * 60_000`, `testTempRoot`, `processTempDir`, `leftover` |
| F46 | desktop/main.ts:156 | correctness | L | any message from the core counts as "listening"; core.ts:9 sends the string `"listening"` | `child.on("message", (message) => { if (message !== CORE_LISTENING) return; ... })` with a shared literal |
| F47 | desktop/main.ts:114 | naming | L | `fell(said, code)`; `told` (:62), `w` (:77), `made` (:272), `e` | `showCoreStopped(stderrTail, exitCode)`, `closeNoticeShown`, `window`, `createdSession`, `event` |
| F48 | desktop/try.ts:12 | clean code | L | the DevTools port 9333 is written both in `DEBUG` and in the spawn argument (:58) | `DEVTOOLS_PORT` used in both places |
| F49 | desktop/try.ts:72 | clean code | L | a fixed `sleep(3000)` before the screenshot | `Runtime.evaluate` of `document.fonts.ready` with `awaitPromise: true` |
| F50 | desktop/try.ts:20 | types | L | `json<T>` returns `reply.json() as T` unchecked; `until` declares no return type | declare `Promise<T>`; check the one or two fields that are read |
| F51 | desktop/build.ts:168 | clean code | L | `files[0]`/`files[1]` are positional | `const setupExe = ...; const portable = ...;` |
| F52 | desktop/build.ts:69 | clean code | L | a delete-list of pdfjs folders: a new folder in a pdfjs update ships silently, a removed one throws | a keep-list `PDFJS_FOLDERS_THE_CORE_READS = ["legacy", "cmaps"]` and remove the rest |
| F53 | desktop/build.ts:77 | types | L | `readJson<Record<string, unknown>>`: `version` is `unknown` and goes into file names and `VIProductVersion` | a typed `{ name: string; version: string; ... }`, failing when `version` is not `x.y.z` |
| F54 | desktop/build.ts:54 | correctness | L | `npm ci` in ui runs only when `node_modules` is missing, so a stale `ui/node_modules` builds the release | always run `npm ci` in ui inside `stage()` |
| F55 | desktop/portable.nsi:328 | clean code | L | magic `183` | `!define ERROR_ALREADY_EXISTS 183` |
| F56 | ui/vite.config.ts:1 | architecture | L | neither type-checked (ui/tsconfig.json includes only `src`) nor linted (biome includes) | add it to `ui/tsconfig.json` `include` and to biome `files.includes` |
| F57 | ui/package.json:82 | architecture | L | `@types/three` sits in dependencies; caret ranges while the root pins exact versions; `typescript ^5.7` while the root uses 7.0.2 | move it to devDependencies, pin exact versions, one TypeScript major |
| F58 | .github/workflows/package.yml:415 | architecture | L | actions are pinned by major tag (`@v7`) | pin by commit SHA |
| F59 | tests/support/helpers.ts:425 | function shape | L | `NullBridge(root, hub, name = "fake", reachText = "", secrets = ...)` takes positional defaults | `new NullBridge({ root, hub, name, reachText, secrets })` |
| F60 | tests/support/slack_kit.ts:290 | naming | L | `slipButtons(rest: FakeWeb)` and `feed(dc: SlackProbe, …)` (:250) carry Discord's names | `slipButtons(web: FakeWeb)`, `feed(bridge: SlackProbe, …)` |

## Renames
| old | new | kind | where | why |
|---|---|---|---|---|
| lobby_kit.ts | (merge into helpers.ts) | file | tests/support/lobby_kit.ts | holds only `freshHome`; the name says "lobby" (exported to tests) |
| Box | ScriptedMailSource | class | tests/support/helpers.ts:385 | says what it is (exported to tests) |
| Box.fails | failureText | field | helpers.ts:393 | a string used as a flag |
| WEB | WEB_OWNER_CALL | variable | helpers.ts:277 | it is a `Call`, the owner's, from the web (exported to tests) |
| unasked | approveWithoutAsking | function | helpers.ts:303 | says what it does to settings (exported to tests) |
| chatsOf | offlineChatParts | function | helpers.ts:204 | it builds an inbox and bots that dial nothing (exported to tests) |
| FAKE_BOT | SILENT_TELEGRAM_BOT | variable | helpers.ts:194 | which API, and what it does |
| QuietCli | OfflineClaudeCli | class | helpers.ts:151 | "quiet" means no run and no network |
| FakeAuth.ok | loggedInAnswer | field | helpers.ts:166 | what the flag answers |
| NullBridge.failing / clearing / noting | reportFailure / clearFailure / reportNote | function | helpers.ts:450-458 | verbs that say what they do (exported to tests) |
| made | (delete) | variable | helpers.ts:46 | dead: setup.ts removes the folder |
| all / own / old | testTempRoot / processTempDir / leftover | variable | tests/support/setup.ts:11,22,14 | say what each folder is |
| Hand | ScriptedToolCaller | class | tests/support/hand.ts:40 | what the fake brain does (exported to tests) |
| Hand.plan / told / hear / reached | toolCalls / toolOutcomes / readsNextSteer / callsMade | field | hand.ts:41-48 | names instead of comments |
| handApp | toolCallerApp | function | hand.ts:81 | follows the class (exported to tests) |
| waiting | waitingSlips | function | hand.ts:100 | what it returns (exported to tests) |
| until | eventually | function | hand.ts:106 and 9 copies | one name and one signature for the poll (exported to tests) |
| Writer | ScriptedWriter | class | tests/support/writer.ts:49 | a fake brain that writes files (exported to tests) |
| Writer.script / after / hang | filesToWrite / filesAfterChecks / hangUntilStopped | field | writer.ts:50-52 | names instead of comments |
| no | refusal | variable | writer.ts:71 | what `before_write` returns |
| chatEnv | writerLobby | function | writer.ts:112 | what it builds (exported to tests) |
| node | nodeCommandJson | function | writer.ts:27 | it returns a JSON array of a command (exported to tests) |
| GREEN / AUTO | PASSING_CHECKS_TOML / AUTO_APPROVE_TOML | variable | writer.ts:29-30 | what the TOML says (exported to tests) |
| bridge | telegramBridge / discordBridge / slackBridge | function | telegram_kit.ts:75, discord_kit.ts:155, slack_kit.ts:213 | three namespaces, one name (exported to tests) |
| dc (Slack) / rest (Slack) | slackBridge / slackWeb | variable | window_kit.ts:66, slack_chat.test.ts throughout | they are not Discord or REST |
| dc / rest (Discord) | discordBridge / discordRest | variable | window_kit.ts:118, discord_chat.test.ts throughout | role names |
| tg | telegramBridge | variable | window_kit.ts:182, telegram_chat.test.ts | abbreviation |
| p | project | parameter | kits, window_kit.ts:64, many tests | one letter |
| make | clientFor / sessionFor | function | discord_kit.ts:58,127, slack_kit.ts:70,183, telegram_kit.ts:49 | what it returns |
| FakeRest.n / FakeWeb.n | postedCount | field | discord_kit.ts:49, slack_kit.ts:54 | one letter |
| FakeWeb.ts | tsOfPost | field | slack_kit.ts:52 | says the mapping |
| msg / dm / said / mentioned | privateMessage / directMessage / channelMessage / mentionMessage | function | telegram_kit.ts:104, discord_kit.ts:194,213,273 | what payload each builds (exported to tests) |
| press / pressing / clicking | buttonClick | function | slack_kit.ts:267, telegram_kit.ts:128, discord_kit.ts:236 | one concept, one name (exported to tests) |
| told / posted / text | sentText | function | telegram_kit.ts:132, discord_kit.ts:246,254 | one concept, one name (exported to tests) |
| ME / MEMBER / CHAN | OWNER_ID / MEMBER_ID / WORK_CHANNEL | variable | the kits | say whose id (exported to tests) |
| Options | SlackBridgeOptions | type | slack_kit.ts:206 | a generic name, exported |
| Session | FakeSession | type | discord_kit.ts:113, slack_kit.ts:170 | it is the fake's |
| Win / Open | ChatWindow / OpenChatWindow | type | window_kit.ts:25,60 | abbreviation (exported to tests) |
| o | options | parameter | window_kit.ts:64,116,180 | one letter |
| diff | addedSince | function | window_kit.ts:62 | it slices what came after a count |
| e, u / a, c / n | ephemeralsBefore, updatesBefore / answersBefore, callsBefore / callsBefore | variable | window_kit.ts:74,137,190 | one letter |
| cmd | command | function | window_kit.ts:38 | abbreviation |
| held | heldCounts | function | probes.ts:51 | returns two counts |
| box / peek | outboxOf / outboxIfAny | function | probes.ts:13,17 | say the difference |
| Term | VirtualTerminal | class | tui_term.ts:10 | abbreviation (exported to tests) |
| r / c / pending | row / column / wrapPending | field | tui_term.ts:18-20 | one letter; the meaning of `pending` |
| lf / csi / put | lineFeed / controlSequence / putChar | function | tui_term.ts:34,45,75 | abbreviations |
| n / move | parameter / distance | variable | tui_term.ts:76-77 | one letter |
| kb | keyboard | variable | tui.test.ts:125 and all uses | abbreviation |
| q | quoted | function | fake_cli.ts:43 | one letter |
| m / p / KINDS / get | mail / resourcePath / RECIPIENT_FIELDS / answerEntity | variable/function | mailbox_server.ts:23,65,16,63 | one letter; generic name |
| Dev / Both / Evil | ScriptedDeveloper / DeveloperWithAnalyst / HostileDeveloper | class | tui.test.ts:53,363,386 | what each one is |
| rig / t / open / flaky | serverAndChat / chat / openChat / interruptibleServer | function/variable | tui.test.ts:229,433,171,243 | what each one is |
| printed / printVia | printMode | function | tui.test.ts:294,330 | one function |
| f / g / fid | feature / declined / featureId | variable | orchestrator_git.test.ts:52,186 | one letter |
| g / q / second / A / B | memory / rows / withSecondConnection / FEATURE_A / FEATURE_B | variable/function | memory.test.ts:19,42,30,16-17 | one letter |
| GL / GH | gitlabProject / githubProject | function | git_host.test.ts:18-19 | abbreviation |
| c / p / q | aborted / duringWait / customWait | variable | aio.test.ts:19,34,39 | one letter |
| period | clockPeriodSeconds | parameter | helpers.ts:238 | the unit |
| win / w | mainWindow / window | variable | desktop/main.ts:58,77 | abbreviation |
| told / leaving | closeNoticeShown / quitting | variable | main.ts:62,61 | say what they hold |
| fell / said / code | showCoreStopped / stderrTail / exitCode | function/parameter | main.ts:114 | say what it does and holds |
| MAC / BAR / BROWSER / HIDDEN | IS_MAC / TITLE_BAR_HEIGHT / BROWSER_PARTITION / HIDDEN_FLAG | variable | main.ts:32,47,55,44 | say what they are |
| DATA / LOG / PACKAGED | DATA_DIR / LOG_FILE / PACKAGED_DATA_DIR | variable | main.ts:39,40,36 | path kinds |
| isWeb / guard / start / made | isWebUrl / fencePage / startApp / createdSession | function/variable | main.ts:56,195,214,272 | say what they do |
| code | exitCode | variable | desktop/core.ts:7 | generic |
| json / ask / until / look / DEBUG | fetchJsonOrNull / devtoolsCommand / pollUntil / probe / DEVTOOLS_ORIGIN | function/variable | desktop/try.ts:20,39,30,12 | say what they do |
| HERE / OUT / dir / packed / made / files | DESKTOP_DIR / RELEASE_DIR / stagedApp / packedAppDir / builtArtifacts / artifacts | variable | desktop/build.ts:29,31,73,101,102,168 | say what they hold |
| npm / stage | runNpm / stageCore | function | build.ts:42,53 | verbs |
| pdfExtras | copyPdfjsRuntimeFiles | variable | ui/vite.config.ts:4 | what the plugin does |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| tests/support/setup.ts:32-35 | git must not read the developer's config, because a test once sent a stored GitLab credential to gitlab.com | a named `isolateGit()` function setting `GIT_CONFIG_*`/`GIT_ALLOW_PROTOCOL`; the reason as one line in standards §7 |
| tests/support/setup.ts:9-10,18-20,27-28 | databases left open on Windows keep files; older runs' folders are removed by later ones; failures there are expected | `removeStaleTempDirsOfEarlierRuns()` with `STALE_TEMP_MS`; `catch` blocks inside functions named for it |
| tests/support/helpers.ts:169-170 | `FakeAuth` must never use the store or config of the folder the tests run in (a key there signs the subscription out) | constructor parameter named `isolatedDir`; a test that asserts `FakeAuth` does not touch `home()` |
| tests/support/helpers.ts:187 | the real auth caches its answer for 30 s | an exported `LOGGED_IN_CACHE_MS` in src/brains/auth.ts, referenced here |
| tests/support/helpers.ts:197, telegram_kit.ts:60 | a 10 ms sleep stands for an empty long poll | `EMPTY_LONG_POLL_MS` constant |
| tests/support/hand.ts:44 | in `told`, null means it ran and a text means it was denied | the `ToolOutcome` union type (F31) |
| tests/support/hand.ts:82 | `realpathSync.native` because the editor names a workspace by its on-disk spelling | `const onDiskSpelling = realpathSync.native(...)` |
| tests/support/writer.ts:33-41,53-60 | the meaning of `run`/`background`/`denied`/`later`, `shells`, `asked` and `refused` | field names `changeRepo`, `keepsRunning`, `deniedBeforeRun`, `afterReturn`, `refusedWrites` |
| tests/support/fake_cli.ts:35-38 | node `--require` through `NODE_OPTIONS` stops node from loading `auth` as a program, and `argv` is shifted | a function `nodeActingAsClaude(script)` and an assertion on `calls()[0][0] === "auth"` (already implied) |
| tests/support/discord_kit.ts:17 | the owner id is a snowflake beyond a JS safe integer | name `OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER`, or `assert.ok(BigInt(ME) > BigInt(Number.MAX_SAFE_INTEGER))` once |
| tests/support/discord_kit.ts:47-55, slack_kit.ts:52-67 | what each fake switch does (`noApp`, `failPosts`, `dmId`, ...) | names such as `failApplicationLookup`, `failMessageCalls`, `openedDmId` |
| tests/support/tui_term.ts:5-9 | which VT sequences are emulated (`A B C D G K J`, `m`/`h`/`l` ignored) | a `SUPPORTED_FINALS` set; an unknown final throws so a new sequence in the TUI is caught |
| tests/support/tui_term.ts:131 | the decoder waits after a lone ESC | import the escape timeout constant from src/ui/tui and wait on it |
| tests/tui.test.ts:36 | readline draws only when TERM says there is a terminal | `forceXtermForReadline()` |
| tests/tui.test.ts:542 | a line feed within 120 ms of Enter is the same key | an exported `SAME_KEY_WINDOW_MS` from src/ui/tui/screen.ts, used by the test |
| tests/slack_chat.test.ts:942, discord_chat.test.ts:896 | the 650 ms sleep outlasts a 500 ms watch | the injected `watchEveryMs` (F3, F4) |
| tests/telegram_chat.test.ts:157 | after 1.3 s the flusher is stuck in its first send | a resolver on the stuck send (F41) |
| tests/proc.test.ts:26-27 | the 500 ms poll of the output file is what is tested | an exported `OUTPUT_POLL_MS` in src/std/proc.ts, used by the test |
| tests/jobs.test.ts:44 | SLOW prints every 250 ms, 12 times: 3 s | `const SLOW = printLines({ everyMs: 250, count: 12 })` |
| tests/layers.test.ts:183 (`// one folder is not one layer`) | the reason behind one assertion | the assert's message argument |
| docs/standards.md:94 (applies to every scenario test, e.g. tests/slack_chat.test.ts:56, tests/memory.test.ts:96) | "a comment line per step" names each step of a scenario; once stripped, the steps lose their names | each step's assertion carries its name as the message argument (as tui.test.ts:440 already does), or one `test()` per step; update standards §7 |
| desktop/main.ts:27-29 | the app id is how Windows allows notifications; a checkout needs its own id so a stale shortcut does not blank the installed icon | `APP_USER_MODEL_ID` / `DEV_APP_USER_MODEL_ID` constants; a line in docs/architecture (desktop) |
| desktop/main.ts:30 | VS Code and the terminal chat look for luxebots on 8765 | the shared `DEFAULT_PORT` (F8) |
| desktop/main.ts:41 | the core gives up on its own after 5 s | `STOP_MS = CORE_STOP_MS + KILL_MARGIN_MS` (F9) |
| desktop/main.ts:35 | on macOS, data beside the `.app`, because a file inside breaks its signature | `function dataBesideAppBundle()` |
| desktop/main.ts:59 | a tray nobody holds is garbage-collected | `let trayHeldAgainstCollection` |
| desktop/main.ts:155 | the core sends one message: it listens | the shared literal `CORE_LISTENING`, checked (F46) |
| desktop/main.ts:216 | hidden menus are what make the zoom, reload and full-screen keys work | `const KEYBOARD_ROLE_MENUS` |
| desktop/main.ts:244-246 | `Notification.isSupported()` is called for its side effect (Electron writes the Start-menu shortcut) | `function registerStartMenuShortcut(): void { Notification.isSupported(); }` |
| desktop/main.ts:254 | AppTranslocation means macOS runs a read-only copy | `const isTranslocated = EXE.includes(...)` |
| desktop/core.ts:5 | `emit("SIGTERM")` returning false means nothing was started | `const stopHandlerRan = process.emit("SIGTERM"); if (!stopHandlerRan) process.exit(0);` |
| desktop/build.ts:34 | electron-builder's tools are CJS; without the package.json they load as ESM | `function markCacheAsCommonJs()` |
| desktop/build.ts:41 | the UI build needs a 4 GB heap on an 8 GB machine | `UI_BUILD_HEAP_MB = 4096` |
| desktop/build.ts:66 | `--omit=optional` leaves out Claude Code's 370 MB | `const WITHOUT_BUNDLED_CLAUDE = "--omit=optional"` |
| desktop/build.ts:68 | the core reads only `legacy/` and `cmaps/` of pdfjs | the keep-list (F52) |
| desktop/build.ts:106 | the app id never changes: Windows finds the installed app by it | the shared `APP_ID` (F7) and a line in docs/architecture |
| desktop/build.ts:112 | `asar: false` because Node strips types only from files on disk | `const TYPE_STRIPPING_NEEDS_PLAIN_FILES = false; asar: TYPE_STRIPPING_NEEDS_PLAIN_FILES` |
| desktop/build.ts:150 | `getMakeNsisPath` is a private electron-builder path that may move | a guarded import that fails with "electron-builder moved getMakeNsisPath" |
| desktop/installer.nsh:185 | `installed.nsh` is written by build.ts at a path built from `${PROJECT_DIR}` | one path, defined in build.ts (`INSTALLED`) and in the include; a check in build.ts that the file exists before `build()` |
| desktop/installer.nsh:189,195,204,223,262 | per-user install only (it writes beside itself); `AllowRootDirInstall` for drive roots; `$0` is the "folder taken" result; NSIS sets `$INSTDIR` only after the leave function | `Var /GLOBAL folderHoldsOthers` in place of `$0`; `!define DRIVE_ROOT_LENGTH 3`; the order rule in docs/architecture (desktop) |
| desktop/portable.nsi:310 | `portable.build` is empty while an unpack runs (an interrupted unpack starts again) | `!define UNPACKED_BUILD_MARK`; the rule in docs/architecture |
| desktop/portable.nsi:328 | 183 means opened twice | `!define ERROR_ALREADY_EXISTS 183` |
| .github/workflows/package.yml:398 | a newer run replaces the one before | already carried by `cancel-in-progress: true`; nothing to add |
| ui/vite.config.ts:3 | pdf.js reads these folders by name at run time | name `copyPdfjsRuntimeFiles` |

## Performance candidates
| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| tests/slack_chat.test.ts:923-966, tests/discord_chat.test.ts:873-920 | in every `npm test` run, and the slowest tests of those files | about 5 s of fixed sleeps per file (650×4, 100, 2300) | inject `watchEveryMs`/`retryDelayMs` into the bridge options; wait with `eventually` | about 10 s of file time; no load-dependent failures | low: options with today's defaults |
| tests/support/{telegram,discord,slack}_kit.ts settle | 91 calls | 50 ms each, about 4.5 s, and still a race | `drained()` probe on the outbox followers | about 4.5 s; deterministic | low |
| tests/tui.test.ts (whole file) | the longest serial file; it sets the suite's wall time | about 42 server+chat rigs in sequence; 5 ms per keystroke, 80 ms per ESC, 90 ms per close | split into 4 files by topic; wait on screen changes in place of fixed key delays | roughly ¾ of this file's wall time once parallel | low |
| tests/telegram_chat.test.ts:157 | per run | 1.3 s fixed | resolve on the stuck send | 1.3 s | low |
| tests/approvals.test.ts:285 | per run | 1 s sleep plus a real 0.6 s limit | injected clock (already used in the third case) | about 1.6 s | low |
| tests/jobs.test.ts:45,78, tests/proc.test.ts:30-32 | per run | real 3 s, 2 s and 1.2–1.8 s children, needed only because the 1 s report rate and the 500 ms poll are real | inject the report interval and the poll interval | about 5 s | medium: these test the real child-process path; keep one real-time case |
| tests/support/helpers.ts:46-56 | each of 181 test processes, at exit | one `rmSync` per temp dir, then setup.ts removes the parent anyway | delete the `made` list | a few ms per process; less I/O on Windows | none |
| package.json:15 | any hung test | a hang is reported after 300 s | `--test-timeout=60000` | fail-fast, up to 4 minutes saved per hang | low: long tests set their own timeout |
| tests/cli.test.ts:474,506, tests/secrets_reload.test.ts:37,42 | per run | a silent poll of up to 15–20 s that hides the real failure point | `eventually` with a 5 s budget and a message | faster and clearer failures | none |
| desktop/try.ts:72 | every packaging CI job, ×3 | a fixed 3 s | await `document.fonts.ready` | about 2–3 s per try | low |

## Keep
- `tests/support/setup.ts`: a home per test (`beforeEach`), a temp root per process, and git isolation (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL`, `GIT_ALLOW_PROTOCOL=file`, `GIT_TERMINAL_PROMPT=0`). These are security, not style.
- No network anywhere: fakes that `implements BotApi`, `RestApi` and `WebApi`, so a change to a port interface breaks the fake at compile time.
- `probes.ts`: a mixin that reaches protected parts of a bridge without widening the production API.
- `window_kit.ts`: one contract over three chat windows with the `WINDOWS` loop. Extend it rather than duplicate (F13).
- `tui_term.ts`: a real VT emulation that lets the TUI tests assert the screen, the scrollback and that hostile bytes never reach the terminal (`assertNoHostileBytes`).
- `tests/layers.test.ts` and `tests/diagrams.test.ts`: architecture checked by machine. Both read imports and docs only, so they survive the comment strip.
- `tests/ui/sending.test.ts`: a `Ports` rig over the real pure queue, logging the protocol in order. It is the model for the other UI tests.
- Test names as behaviour sentences; table-driven pure tests (`git_host.test.ts` `CASES`).
- `desktop/main.ts`: fenced `persist:browser` partition blocked from 127.0.0.1/localhost/[::1], `will-attach-webview` hardening (no preload, sandbox, context isolation), permission handlers bound to the origin, single-instance lock, quit that waits for the core.
- `installer.nsh` and `portable.nsi`: they remove only what was installed (the generated `installed.nsh`) and keep the data. `package.yml:437-439` checks this on a real install and uninstall.
- `desktop/try.ts`: a smoke test of the real packages in CI (start, page shows, screenshot, clean quit).
- `desktop/build.ts`: everything downloaded stays in `.cache`; nothing is published; Claude Code is not bundled.
- `package.yml`: `permissions: contents: read`, concurrency cancel, `if-no-files-found: error`.
- Root `package.json` pins exact versions.
