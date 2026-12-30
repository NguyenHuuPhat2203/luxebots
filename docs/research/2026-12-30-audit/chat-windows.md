# Audit: chat-windows (`src/ui/chat_apps/`, `src/ui/tui/`, `src/ui/editor/`, 7,129 lines)

## Summary
- The layers hold: every file is in `ui`, takes its ports (`Hub`, `*Host`, `Parts`) from the composition root, and imports nothing outward. `ChatBridge` is a real Template Method, and `LETTERS`, `WORDS`, `ChatCommands.table` and `BotAdmin.table` are tables that do their job.
- The three bridges copy a lot from each other: a session loop, the slip-button press policy, a Reject modal, the guest gate, image download, the live message, a DM cache and the connect/drop reset. Each copy has drifted: Slack checks `canAnswerSlip` and `foreign`, Telegram and Discord check `owns`; Discord skips an oversized image without a word while Slack throws.
- Names are the weakest part. There are about 190 one- or two-letter names (`p`, `d`, `m`, `s`, `r`, `t`, `c_`, `p_`), and helpers in different files share a name but mean different things (`chatOf`, `verbOf`, `text`, `Bridge`).
- Performance: the editor endpoint sleeps 10 ms after each word it streams, so a 1,000-word answer takes 10 s longer. All three bridges follow every project's channel even when no app is connected. The `Outbox.outs` and `EditorEndpoint.editors` maps grow without a bound.
- `BotFile` reads and writes its JSON without `readJson` and `writeJson`, so a crash in the middle of a write can lose the allow list and the owner.
- `BotAdmin.setToken` records the tokens in the order they were typed, not the store's order, so a Slack paste of `xoxb… xapp…` connects twice.

## Scores
| Axis | Score | Reason |
| --- | --- | --- |
| naming | 2.2 | ~190 terse names (`p`, `d`, `m`, `r`, `s`, `t`, `p_`, `c_`, `fid`, `cid`, `rl`, `ws`); names collide across files (`chatOf`, `verbOf`, `text`, `Bridge`); `Hub` has members called `switch` and `nothing` |
| function shape | 3.0 | Most functions are short, but there are 7 and 6 positional parameters (`EditorTurn`, `startJobs`), bare booleans (`connected(…, keepOn)`, `channel(id, on)`, `export(…, raw)`, `writing(…, slipNext, …, running)`), tuple results (`[Project, SlipMsg]`, `Held`), and methods of 45–60 lines (`SlackChat.click`, `connect`, `EditorEndpoint.newTurn`, `stream`) |
| types | 3.2 | Every function declares its signature, but 39 `as` casts (`parts.pop() as string` ×3, `m.user as string`, `m.author as DUser`) and most locals are inferred, not declared |
| clean code | 2.6 | Bridge code duplicated ×2–3; magic numbers (2000, 500, 900, 4014, 1440, 10/11/12, 86_400_000); flag arguments; units mixed between s and ms |
| architecture | 4.0 | Layer-clean, ports at the seams, composition in `cli.ts`; still, `outbox.ts` imports `mail/inbox` and `reports/routines` only for two chat ids, and `tools.ts` reads files synchronously |
| OOP and SOLID | 2.9 | `ChatBridge` has about six reasons to change; `BotAdmin` is wired through 16 hand-written lambdas; probes reach `protected` and test-only members; `TuiChat.step` and `OwnCommands.run` are type switches |
| patterns | 3.4 | Template Method, policy tables and Observer are used well; the session loop, the live message and the press policy should be one template or strategy in the base, and are not |
| performance | 2.7 | A 10 ms sleep per word in the editor; three idle pumps per project; unbounded maps; the whole Copilot history parsed six times per request |

## Systematic problems

### 1. The three bridges duplicate what `ChatBridge` should own (17 places)
| What | Telegram | Discord | Slack | One home |
| --- | --- | --- | --- | --- |
| Session loop: off → sleep 2000; link the abort; watch every 500 ms; run; fatal → wait for a new client | `telegram_chat.ts:120-149` (poll variant, same head 121-125) | `discord_chat.ts:179-221` | `slack_chat.ts:174-207` | `ChatBridge.session(signal, open: () => {run, error})`; Discord keeps only its 4014 fallback |
| Factory defaults (`clock`, `secrets`) | `telegram_chat.ts:95-97` | `discord_chat.ts:146-149` | `slack_chat.ts:127-133` | base `Parts` with `clock` and `secrets`, resolved once in the base |
| `api()` throws "no bot" + `connected` | `telegram_chat.ts:105-116` | `discord_chat.ts:160-167` | `slack_chat.ts:162-169` | `protected client: Client \| null` in the base, `ChatBridge<Id, Client>` |
| Event failure → `failed: <error>` to the chat | `telegram_chat.ts:163-174` | `discord_chat.ts:239-245` | `slack_chat.ts:309-313` | `receive` wraps itself and uses `Incoming.reply` |
| Slip with buttons: `parts.pop() as string`, then a loop | `telegram_chat.ts:296-301` | `discord_chat.ts:545-547` | `slack_chat.ts:490-495` | the base sends the lead parts with `sendText`; the hook gets `(chat, last, key, choices)` |
| Press policy (allowed? owner? stale? foreign? decide) | `telegram_chat.ts:196-246` | `discord_chat.ts:399-432, 455-490` | `slack_chat.ts:335-412, 424-455` | `ChatBridge.press(user, id): PressOutcome` (a union: refused text, stale notice, reject asked, decided); the transport only renders it |
| Server-thread Stop (running? work channel? allowed?) | – | `discord_chat.ts:438-452` | `slack_chat.ts:357-363` | `ChatBridge.stopInThread(chat, parentChannel, user)` |
| Guest gate (`guests.check`, then post or drop) | – | `discord_chat.ts:338-347` | `slack_channels.ts:223-229` | `GuestLimiter.admit(user, chat, running, post)` |
| Image download (cap, type, size, base64) | `telegram_chat.ts:183-189` | `discord_chat.ts:354-366` (skips oversize) | `slack_people.ts:61-74` (throws) | one `downloadImages(files, {guest}, fetch)` in `ui/images.ts`, with one rule for an oversized image |
| Drop the bot's own mention | – | `discord_chat.ts:320-325` | `slack_channels.ts:155-159` | `withoutMention(text, botId, pattern)` |
| Reject modal: `why${key}`, "What should change?", `slice(3)` | `telegram_chat.ts:237-245` (force_reply) | `discord_chat.ts:461-484, 492-509` | `slack_chat.ts:386-406, 424-455` | `REJECT_MODAL_PREFIX` and `REJECT_QUESTION` in `chat_bridge.ts`; `modalKey(id)` |
| DM opened once, then cached | – | `discord_chat.ts:551-562` | `slack_people.ts:48-58` | `DmCache` (in `bounded.ts`, so it is bounded too) |
| Connect and drop reset the same state twice in one class | – | `discord_chat.ts:580-585` = `597-603` | `slack_chat.ts:548-551` = `568-575` | `private forgetBot()` called by both |
| Invite or app link fetched, and an `isOSError` failure ignored | – | `discord_chat.ts:586-592` | `slack_chat.ts:553-563` | `linkOrEmpty(fetch)` in the base |
| Live message: post with Stop, edit when due, close | `telegram_chat.ts:252-288` (own rate check, in seconds) | `discord_out.ts:69-107` | `slack_out.ts:175-257` (non-stream branch 194-200, 241-249) | `LiveMessages<Ref>` over a `{post, edit}` port; Slack's stream is a subclass; Telegram's draft uses `LiveMessage.due` with its own interval |
| Stop button id `"stop"` | – | `discord_out.ts:7`, `discord_chat.ts:440,458` | `slack_out.ts:13-15`, `slack_chat.ts:359,372` | `STOP_ID` in `live_message.ts` |
| `protected readonly limit = LIMIT` | `telegram_chat.ts:250` | `discord_chat.ts:511` | `slack_chat.ts:457` | constructor argument `maxMessageChars` |
Rule: a behaviour two transports share lives once in `ChatBridge` (or in a helper of `chat_apps/`). A transport subclass holds only API calls and payload shapes.

### 2. Terse names (~190: ~90 declared variables, the rest parameters and loop variables)
Examples: `editor/chat.ts:473-474` (`p_`, `c_`), `discord_chat.ts:410` (`d: Interaction`), `outbox.ts:174` (`fid`), plus `chat_bridge.ts:396` (`r`), `slip_book.ts:146` (`q`, `a`), `tui/screen.ts:93` (`up(n)`).
Rule: one or two letters only for an index or a one-expression lambda. Every other name is the domain noun (`project`, `interaction`, `channel`, `pendingReject`).

### 3. One name, two meanings across the area (8)
`chatOf` (`telegram_chat.ts:326` vs `ui/slips.ts:97`), `verbOf` (`tui/dock.ts:137` vs `chat_bridge.ts:54`), `text` (`editor/messages.ts:34`, `editor/picker.ts:160`, `slack_out.ts:10`), `Bridge` (`editor/tools.ts:87` vs `ChatBridge`), `chat.ts` (×2 files), `answer` (`discord_chat.ts:373` vs `ui/slips.ts` `answer`), `stale` (×2 different signatures), `now` (`slack_chat.ts:241`: runs work now, not a clock).
Rule: one concept, one name (standards §5); a name already exported elsewhere is not reused for something else.

### 4. Magic values (~40)
Examples: `discord_chat.ts:207` (`" 4014"`), `discord_chat.ts:296` (`10 \|\| 11 \|\| 12`), `editor/chat.ts:194,225` (`900` twice), plus `2000`/`500`/`5000` in every serve loop, `guest_limiter.ts:29` (`86_400_000`), `tui/screen.ts:337` (`80`), `tui/chat.ts:232` (`2000`).
Rule: a named constant with its unit in the name (`_MS`, `_S`), declared once.

### 5. Flag arguments and tuple results (~14)
Examples: `bot_file.ts:187` (`keepOn`), `chat_commands.ts:76-82` (`member: boolean` in fourth place), `tui/client.ts:154-158` (`raw: boolean`), plus `chat_bridge.ts:87,448` (`[Project, SlipMsg]`), `slip_book.ts:9` (`Held` tuple), `telegram_chat.ts:331` (`[number, number | null]`).
Rule: an options object, or two methods, instead of a boolean; a named interface instead of a tuple.

### 6. Units mixed between seconds and milliseconds (6)
`editor/tools.ts:89,112` (`performance.now()/1000`, `settle = 0.5`), `editor/chat.ts:194`, `telegram_chat.ts:28,262`, against `live_message.ts:3` (`EDIT_EVERY` in ms) and `slack_channels.ts:9`.
Rule: milliseconds everywhere, and the unit in the name.

## Findings
| ID | file:line | category | severity | problem | concrete fix |
| --- | --- | --- | --- | --- | --- |
| F1 | src/ui/editor/chat.ts:459-464 | performance | H | Every word of a reply is its own SSE chunk, followed by `await sleep(10)`: 1,000 words add 10 s to an answer, plus 1,000 `JSON.stringify` calls | Yield one chunk per line, or per ≤200 characters, with no sleep; if Copilot needs pacing, sleep once per chunk, not per word |
| F2 | src/ui/chat_apps/discord_chat.ts:179-221 | duplication | H | The session loop is copied in `slack_chat.ts:174-207` (abort linking, 500 ms watch, fatal wait) | `ChatBridge.session(signal, open)`; each transport passes its client factory; Discord keeps its 4014 retry as a hook |
| F3 | src/ui/chat_apps/telegram_chat.ts:200-210 | SOLID/correctness | H | Three different press policies: Telegram and Discord (`discord_chat.ts:420-425`) check `owns`, Slack (`slack_chat.ts:376-385`) checks `canAnswerSlip` + `foreign`. Today only Slack runs on a company server (`cli.ts:248`), so the gap is latent, but the base already has `canAnswerSlip` and the three copies are drifting | One `ChatBridge.press(user, buttonId): PressOutcome`; the transports render the outcome |
| F4 | src/ui/chat_apps/bot_admin.ts:282 | correctness | M | `this.live = token` keeps the typed order; `stored()` (`:122-125`) joins in `tokenNames` order. Slack pasted as `xoxb… xapp…` → `setAll` announces → `follow` sees a difference → connects a second time and the Socket session restarts | `this.live = this.tokenNames.map((name) => values[name]).join(" ")`, with `values = this.tokens.tokenValues(token)` |
| F5 | src/ui/chat_apps/bot_file.ts:63-66 | clean code/safety | H | `existsSync` + `readFileSync` + `JSON.parse`: a broken file throws without naming itself and stops the server from starting; `write` (`:302-307`) is a bare `writeFileSync`, so a crash mid-write loses the allow list, the owner and the slips (standards §4) | `readJson(file, {})` and `writeJson(file, config, { mode: 0o600 })` |
| F6 | src/ui/chat_apps/outbox.ts:214-218 | performance | M | `flushing` runs `startPumps` every second whether the bot is connected or not; `cli.ts:281-283` builds all three bridges, so every project has three queues woken by every trace delta | Start pumps only while `route.sending()`, and stop them on drop; the pump's start already reads `listSlips` |
| F7 | src/ui/chat_apps/outbox.ts:112-126 | performance/memory | M | An `Out` (with its own `Lines`) is made for every chat and never removed; each guest thread on Discord or Slack adds one, and `flushing` scans them all every second | Delete an `Out` after a flush that leaves no turn, no text and no slips (`turn === null && text === "" && slips.length === 0`) |
| F8 | src/ui/editor/chat.ts:314 | memory | M | `editors` keeps one `EditorChat` (a `Bridge`, `Calls`, tools) per Copilot conversation for the server's whole life | Bound it with `trim` from `bounded.ts`, or drop an entry when its last turn ends with no pending call |
| F9 | src/ui/chat_apps/chat_bridge.ts:70-137 | SOLID (S) | M | `ChatBridge` holds the failure state, the access rules (`allowed`, `owns`, `company`, `mappedUser`, `canAnswerSlip`, `foreign`), the receive pipeline, the Reject-reason map, the outbox facade and the admin facade | Pull out `BotAccess` (the rules over `BotFile` + `Hub.user`) and `FailureLog` (`fail`/`note`/`clear`/`error`); the bridge composes them |
| F10 | src/ui/chat_apps/discord_out.ts:69-107 | duplication | M | `finish` and `show` are `slack_out.ts:175-200, 202-257` without the stream branch | `LiveMessages<Ref>` over `{post, edit}` in `live_message.ts`; `SlackOut` adds the stream as a subclass |
| F11 | src/ui/chat_apps/discord_chat.ts:357-361 | correctness/duplication | M | An oversized image is skipped without a word on Discord; Slack (`slack_people.ts:68-70`) throws "an image of 5 MB at most" | One `downloadImages` in `ui/images.ts` with one rule (refuse in words); its message is built from `MAX_IMAGE_BYTES` |
| F12 | src/ui/chat_apps/chat_commands.ts:104 | duplication | M | `cur.workspace \|\| resolveReal(cur.repo)` repeats `repoKey` from `slip_book.ts:15` (standards: "one home for one rule") | Export `repoKey` from one module (`ui/project.ts`, as `Project.key`) and use it in both |
| F13 | src/ui/chat_apps/slack_chat.ts:62-63 | fragility | M | Slack's notices come from `RESTART`/`STALE` via `.replace("/approve", "/lux approve")`; if the base sentence changes, the replace silently does nothing | `restartNotice(commandPrefix: string)` and `staleNotice(commandPrefix)` in `chat_bridge.ts` |
| F14 | src/ui/editor/tools.ts:258-271 | correctness/perf | M | `replace_all` reads the file synchronously twice (line 270, then 261 inside `swap`); a write between the reads makes `oldString` stale; `swap` normalizes the path and `edit` does not | Read once, then pass `old` and `new` to `bridge.call`; use `path.normalize` in both |
| F15 | src/ui/editor/chat.ts:144-152 | function shape | M | `EditorTurn` takes 7 positional parameters, the last a bare `tools: boolean` | `new EditorTurn({ bridge, lines, task, project, chat, queue, offersTools })` |
| F16 | src/ui/editor/chat.ts:280-287 | function shape | M | `startJobs(c, p, chat, said, kit, stalled)`: 6 positional parameters | `startJobs(request, { project, chat, said, kit, stalled })` |
| F17 | src/ui/editor/messages.ts:34-43 | performance | M | `text()` runs over the whole history in `lastUserText`, `editorCwd` (twice), `environment`, `chatId`, `editorContext` and `settleStalled`; Copilot resends everything on each request | Map `messages` to `{role, text}` once in `completions` and pass that |
| F18 | src/ui/tui/chat.ts:308-337 | patterns | M | `step` is an `if (msg.type === …)` chain; the web already routes the same union through `makeHandlers` (`ui/src/feedStream.ts`) | `const HANDLERS: Partial<Record<ChannelMsg["type"], (msg) => void>>` |
| F19 | src/ui/tui/own.ts:12 | duplication | M | `OWN` repeats the names of the `if` chain in `run` (`:85-97`); they can drift | `const OWN: Record<string, (args: string[]) => Promise<void>>`; `Object.keys(OWN)` feeds `complete` |
| F20 | src/ui/tui/own.ts:122-142 | clean code | M | `saved` both exports a file and returns a process exit code (command and query mixed) | `exportToFile(args): Promise<boolean>`; print mode maps `true`/`false` to 0/1 |
| F21 | src/ui/chat_apps/chat_bridge.ts:373 | performance | L | Images are downloaded (up to 5 MB each) before the secret refusal (`:382`), the command check and the Reject-reason path, which never use them | Download images only on the `speak` path |
| F22 | src/ui/chat_apps/slip_book.ts:15 | performance | L | `repoKey` calls `resolveReal` (a synchronous `realpath` walk) for every saved slip on each `decision` message (`decided` :150), ×3 bridges | `WeakMap<Project, string>` cache, or `Project.key` computed once (F12) |
| F23 | src/ui/chat_apps/bot_file.ts:187 | function shape | M | `connected(name, link, keepOn = false)` is a flag argument | `connected(name, link)` plus `reconnected(name, link)` that keeps `on` |
| F24 | src/ui/chat_apps/bot_file.ts:213 | function shape | L | `set(field: "on" \| "reports", v)` with a bare boolean, and `channel(id, on)` at `:281` | `turn(field, { on })`, `openWorkChannel(id)` / `closeWorkChannel(id)` |
| F25 | src/ui/chat_apps/chat_commands.ts:76-82 | function shape | M | `run(p, chat, text, member, account)` puts a bare `member` in fourth place; called at `chat_bridge.ts:393` | `run({ project, chat, text, seat: "member" \| "owner", account })` |
| F26 | src/ui/chat_apps/chat_bridge.ts:87 | types | M | `[Project, SlipMsg]` tuples (`rejecting`, `dropReason` :448, `ChatHost.dropReason`); `Held` tuple in `slip_book.ts:9` | `interface PendingReject { project; slip }`, `interface HeldSlip { project; chat; slip }` |
| F27 | src/ui/chat_apps/hub.ts:7-18 | naming | M | `current`, `known`, `switch`, `user`, `nothing` (exported, used by `cli.ts`/`server.ts`) do not say what they return | `currentProject`, `knownRepos`, `switchRepo`, `serverUser`, `noToolsKit` |
| F28 | src/ui/chat_apps/telegram_chat.ts:326 | naming | M | A private `chatOf` builds a chat key; the exported `ui/slips.ts:97` `chatOf` maps a feature to its chat | `chatKey(chatId, topicId)`, and `where` → `chatAddress` returning `{ chatId, topicId }` |
| F29 | src/ui/editor/tools.ts:87 | naming | M | `Bridge` (exported) is a relay of editor tool calls; the area already has `ChatBridge` | `EditorCallRelay` |
| F30 | src/ui/tui/dock.ts:137 | naming | L | A private `verbOf(ask, line)` reads a typed answer; the exported `chat_bridge.ts:54` `verbOf(id)` reads a button id | `typedVerb`; the `/^[1-9]$/` at `:140` and `:182` becomes `const CHOICE_DIGIT` |
| F31 | src/ui/chat_apps/discord_chat.ts:296 | magic values | M | Thread channel types `10 \|\| 11 \|\| 12`, `auto_archive_duration: 1440` and `slice(0, 80)` (`:305-308`), close code `" 4014"` (`:207`), modal component types (`:473-478`), button styles (`:532`) | `THREAD_TYPES`, `ARCHIVE_AFTER_MIN`, `THREAD_NAME_MAX`, `CLOSE_DISALLOWED_INTENTS`, `COMPONENT`, `BUTTON_STYLE` |
| F32 | src/ui/editor/chat.ts:194 | magic values | M | `900` (seconds) twice (`:194`, `:225`), and `tools ? 100 : 500` (`:205`) | `TURN_SILENCE_LIMIT_MS`, `TOOL_POLL_MS`, `TEXT_POLL_MS` |
| F33 | src/ui/chat_apps/telegram_chat.ts:252-288 | duplication | M | The draft's rate check (`tail !== text \|\| now - at > DRAFT_EVERY`, in seconds) re-implements `LiveMessage.due` (in ms) | `class Draft extends LiveMessage` with `DRAFT_REFRESH_MS`; drop the `/1000` |
| F34 | src/ui/chat_apps/telegram_chat.ts:168 | clean code | L | `CALL_WAIT` is passed explicitly in 8 calls (`:168,200,213,228,241,267,314,320`) though `call` defaults to it | Drop the argument; keep `wait` only for `getUpdates` |
| F35 | src/ui/chat_apps/discord_chat.ts:580-585 | duplication | M | `connect` resets `dms`, `sender`, `places`, `me`, `intents` and `drop` (`:597-603`) resets the same; likewise `slack_chat.ts:548-551` / `568-575` | `private forgetBot(): void`, called by both |
| F36 | src/ui/chat_apps/slack_chat.ts:521-528 | duplication | L | `need` splits the token twice and repeats `pair`'s prefix tests | `pair` returns `{ app?, bot? }`; `connect` names what is missing from that |
| F37 | src/ui/chat_apps/slip_book.ts:105 | duplication | L | `markAnswered` re-implements `bounded.trim` with its own cap | `trim(this.taken, MAX_ANSWERED)`, where `trim` takes the cap |
| F38 | src/ui/chat_apps/guest_limiter.ts:36-56 | correctness | L | The guest's daily count goes up (`:42-43`) before `ONE_AT_A_TIME`/`BUSY` refuse, so refused messages use up the 20-a-day allowance | Count after the concurrency checks pass (or say in `chat-apps.md` that refused messages count) |
| F39 | src/ui/chat_apps/guest_limiter.ts:46 | performance | L | `[...this.active]` copies the map on every guest message; deleting from a `Map` while iterating it is safe | `for (const [chat, guest] of this.active)` |
| F40 | src/ui/chat_apps/outbox.ts:173 | types | L | `take` returns `Promise<void> \| void` (sync or async depending on the branch) | `private async route(...): Promise<void>` |
| F41 | src/ui/chat_apps/chat_bridge.ts:65-66 | clean code | L | `UNMAPPED` is a template filled with `.replace("<app>")` (`:361`) | `const unmapped = (app: string, id: string): string => …` |
| F42 | src/ui/chat_apps/chat_bridge.ts:298-301 | types | M | `sendSlip(chat, parts, …)` is given a list that is never empty, so the three hooks call `parts.pop() as string` | Hook signature `sendSlip(chat, last: string, key, choices)`; the base sends the lead parts |
| F43 | src/ui/chat_apps/slack_chat.ts:256-257 | types | L | `m.user as string` twice after `route` checked it; also `discord_chat.ts:338` `m.author as DUser` | `Routed` carries `user: string`; Discord's `asked` returns the author |
| F44 | src/ui/tui/client.ts:6 | clean code | L | `setTimeout as sleep` from `node:timers/promises` beside `std/aio` `sleep` (a second convention) | `import { sleep } from "../../std/aio.ts"` |
| F45 | src/ui/tui/client.ts:243 | errors | L | The bare `catch` also swallows a bad JSON payload or a throwing `onMsg`, which then shows as "connection lost, retrying" | Catch only network and abort errors; a parse error is reported through `onMsg`'s error path |
| F46 | src/ui/tui/chat.ts:403-415 | temporal coupling | M | `open` swaps `this.write` to a collector and swaps it back; a throw from `put` between them is safe only because of the `finally` | `render(log): string[]` as a pure method that returns lines; `open` prints the tail |
| F47 | src/ui/tui/chat.ts:524-525 | clean code | M | `await this.client.chats()` twice, the first result thrown away; the reason is only in a comment | `private async drainStream(): Promise<void>` with the reason in its name and in `tui.md` |
| F48 | src/ui/tui/client.ts:154-158 | function shape | L | `export(chat, format, raw: boolean)`; `stream(onMsg, up, down)` has positional callbacks and `up(again: boolean)` | `export(chat, { format, raw })`; `stream({ onMessage, onUp, onDown })` |
| F49 | src/ui/editor/messages.ts:42 | clean code | L | A null `content` becomes the string `"None"` (a Python port artifact), and that string is what the agent receives as a tool result | Return `""`; `NOT_RUN` already covers a missing result |
| F50 | src/ui/editor/tools.ts:77 | magic values | L | `{1,49}` is "64 minus `mcp__luxebots__`", known only from a comment | `` new RegExp(`^[A-Za-z0-9_-]{1,${64 - MCP_PREFIX.length}}$`) `` with `MCP_PREFIX` from `brains/claude_values.ts` |
| F51 | src/ui/editor/tools.ts:89 | units | L | `last` and `take(settle = 0.5)` are in seconds through `performance.now()/1000`; the rest of the code uses ms | `lastCallAtMs`, `takeSettled(quietMs = CALL_SETTLE_MS)` |
| F52 | src/ui/editor/chat.ts:200-214 | performance | L | Every 100 ms tick of an open turn creates an `AbortController`, a timer and an `AbortSignal.any`; `busy()` (`:196`) spreads `fids` each loop | `q.get(AbortSignal.any([AbortSignal.timeout(POLL_MS), stopped]))`, and test `busy` only when the queue is empty |
| F53 | src/ui/editor/chat.ts:396-405 | types | L | `(await req.json()) as ChatBody` and then `[...c.messages]` throw a 500 when `messages` is not an array | `Array.isArray(body.messages) ? body.messages : []`, as `tools` already does |
| F54 | src/ui/chat_apps/outbox.ts:89-96 | encapsulation | L | `get`, `all` (and `SlipBook.answered`, `SlackChat.pending`/`posted` `protected`) exist for `tests/support/probes.ts` | Tests watch the fake transport's sends; remove the probe accessors |
| F55 | src/ui/chat_apps/chat_bridge.ts:96-136 | SOLID (I/D) | L | 30 lines of lambdas forward the bridge's own protected methods to `BotAdmin` | `ChatBridge` implements `BotTokens & BotView & BotPeople` as one `BotAdminTarget`, passed as `this` |
| F56 | src/ui/chat_apps/outbox.ts:4-5 | architecture | L | `outbox.ts` imports `mail/inbox.ts` and `reports/routines.ts` only for `INBOX_CHAT` and `ROUTINES_CHAT` | `OutboxRouting.isReportChannel(channel)` given by the composition root |
| F57 | src/ui/chat_apps/slack_chat.ts:241 | naming | L | `now(work)` runs work now; everywhere else `now` is a clock; `ordered`/`track` say little | `runNow`, `runInOrder`, `trackWork` |

## Renames
| old | new | kind | where | why |
| --- | --- | --- | --- | --- |
| `chat_apps/chat_bridge.ts` `RESTART` | `RESTART_NOTICE` (exported) | variable | chat_bridge.ts:32 | It is a sentence, not an event |
| `STALE` | `STALE_NOTICE` (exported) | variable | chat_bridge.ts:36 | Same |
| `LETTERS` | `VERB_LETTERS` | variable | chat_bridge.ts:46 | Says what is lettered |
| `choices` | `slipButtons` (exported) | function | chat_bridge.ts:49 | It returns buttons |
| `verbOf` | `verbOfButton` (exported) | function | chat_bridge.ts:54 | Collides with `dock.ts` `verbOf` |
| `Choice` | `SlipButton` (exported) | type | chat_bridge.ts:40 | Same |
| `book` | `slipBook` | field | chat_bridge.ts:85 | — |
| `file` | `botFile` | field | chat_bridge.ts:74 | — |
| `rejecting` | `pendingRejects` | field | chat_bridge.ts:87 | — |
| `fail` / `note` / `clear` / `failed` | `recordFailure` / `recordRetryFailure` / `clearFailure` / `reportEventFailure` | function | chat_bridge.ts:194-216 | `note` and `clear` say nothing |
| `out(chat, root)` | `outboxOf` | function | chat_bridge.ts:479 | — |
| `speak` | `tellDeveloper` | function | chat_bridge.ts:409 | — |
| `admit` | `admitSender` | function | chat_bridge.ts:432 | — |
| `refused` | `secretRefusal` | function | chat_bridge.ts:426 | — |
| `foreign` | `isOtherUsersSlip` | function | chat_bridge.ts:468 | Boolean name says what is true |
| `settle` | `answerHeldSlip` | function | chat_bridge.ts:460 | — |
| `dropReason` | `takePendingReject` | function | chat_bridge.ts:448 | It also returns |
| `start()` | `adoptStoredTokens` | function | chat_bridge.ts:174 | — |
| `writing` | `showRunningTail` | function | chat_bridge.ts:285 | — |
| `limit` | `maxMessageChars` | field | chat_bridge.ts:276 | — |
| `noBot` / `hello` / `reach` | `noBotHelp` / `startGreeting` / `reachSteps` | field | chat_bridge.ts:259-332 | — |
| `drop()` | `forgetClient` | function | chat_bridge.ts:318 + 3 bridges | — |
| `p`, `r`, `t`, `m` | `project`, `pendingReject`, `notice`, `incoming` | variable | chat_bridge.ts:355-406 | — |
| `Hub.current` / `known` / `switch` / `user` / `nothing` | `currentProject` / `knownRepos` / `switchRepo` / `serverUser` / `noToolsKit` (exported) | field | hub.ts:7-18 | Say what they are |
| `Out` | `ChatOutbox` (exported) | type | outbox.ts:15 | — |
| `take` | `routeMessage` | function | outbox.ts:173 | — |
| `pump` / `pumps` / `startPumps` | `followProject` / `followers` / `followNewProjects` | function/field | outbox.ts:81-170 | — |
| `route` / `send` | `routing` / `sending` | field | outbox.ts:78-79 | Match the interface names |
| `fid`, `own`, `asks`, `s`, `cut` | `channel`, `ownTraceKind`, `asksBefore`, `queued`, `slipParts` | variable | outbox.ts:174-262 | — |
| `Held` | `HeldSlip` (interface) | type | slip_book.ts:9 | — |
| `open` / `taken` | `waiting` / `answeredKeys` | field | slip_book.ts:39-40 | — |
| `press` | `verdictOf` | function | slip_book.ts:109 | It is a query |
| `q`, `a` | `project`, `slip` | variable | slip_book.ts:146 | — |
| `knock` | `admitOrRequest` | function | bot_file.ts:127 | — |
| `c` | `config` | variable | bot_file.ts (×6) | — |
| `set` / `channel` / `rows` | `turn` / `setWorkChannel` / `peopleView` | function | bot_file.ts:213,281,289 | — |
| `strangers` | `askedThisRun` | field | bot_file.ts:61 | — |
| `Sub` / `subs` | `Subcommand` / `subcommands` | type/field | bot_admin.ts:78,95 | — |
| `live` | `tokensInUse` | field | bot_admin.ts:92 | — |
| `follow` | `followStoredTokens` | function | bot_admin.ts:143 | — |
| `person` | `answerPerson` | function | bot_admin.ts:331 | — |
| `opened` | `workChannelsText` | function | bot_admin.ts:241 | — |
| `solo` | `personalOnly` | variable | bot_admin.ts:197 | — |
| `View` / `People` / `Ports` | `BotView` / `BotPeople` / `BotAdminPorts` (exported) | type | bot_admin.ts:41-73 | Too generic for exports |
| `Slash` / `Call` / `ChatHost` | `BridgeCommand` / `CommandCall` / `ChatCommandsHost` | type | chat_commands.ts:20-43 | `Slash` also names a Slack type |
| `DIGITS` | `ASCII_DIGITS` (exported) | variable | chat_commands.ts:12 | Carries the comment's knowledge |
| `mine`, `row` | `ownCommand`, `command` | variable | chat_commands.ts:89-90 | — |
| `check` | `refusal` | function | guest_limiter.ts:28 | Returns a refusal or null |
| `spent` / `spentAll` / `told` / `active` | `messagesByGuest` / `messagesAllGuests` / `toldLimit` / `guestByRunningChat` | field | guest_limiter.ts:16-20 | — |
| `due` / `sent` / `at` | `isEditDue` / `markSent` / `sentAt` | function/field | live_message.ts:10-23 | — |
| `trim` / `remember` | `dropOldest` / `rememberBounded` (exported) | function | bounded.ts:6-14 | — |
| `TUser`/`TMessage`/`TCallback`/`TUpdate` | `TelegramUser`/`TelegramMessage`/`TelegramCallback`/`TelegramUpdate` | type | telegram_chat.ts:46-63 | No one-letter prefixes |
| `make` / `bot` / `offset` | `makeClient` / `client` / `nextUpdateId` | field | telegram_chat.ts:79-91 | — |
| `person` | `displayName` | function | telegram_chat.ts:73 | — |
| `chatOf` / `where` | `chatKey` / `chatAddress` | function | telegram_chat.ts:326,331 | Collides with `slips.ts` `chatOf` |
| `DUser` / `DMessage` | `DiscordUser` / `DiscordMessage` | type | discord_chat.ts:74-85 | — |
| `REPLY` / `EPHEMERAL` | `CALLBACK_TYPE` / `EPHEMERAL_FLAG` | variable | discord_chat.ts:54-56 | — |
| `me` | `botUserId` | field | discord_chat.ts:142 | — |
| `d` / `m` / `to` / `here` | `interaction` / `message` / `target` / `place` | parameter/variable | discord_chat.ts:227-509 | — |
| `asked` | `serverTarget` | function | discord_chat.ts:255 | — |
| `words` | `textWithoutMention` | function | discord_chat.ts:320 | — |
| `answer` / `whisper` / `restart` / `stale` | `respond` / `replyPrivately` / `answerStaleRestart` / `answeredOrGone` | function | discord_chat.ts:373-408 | `answer` collides with `slips.ts` |
| `interact` | `handleInteraction` | function | discord_chat.ts:328 | — |
| `sender` | `out` → `discordOut` / `slackOut` | field | discord_chat.ts:138, slack_chat.ts:88 | — |
| `Live` | `LiveDiscordMessage` / `LiveSlackMessage` | class | discord_out.ts:11, slack_out.ts:18 | — |
| `SFile` / `SMessage` | `SlackFile` / `SlackMessage` (exported) | type | slack_channels.ts:14-27 | — |
| `ChannelHost` | `SlackChannelsHost` (exported) | type | slack_channels.ts:37 | — |
| `asked` / `seen` / `tkey` | `threadTarget` / `seenMessages` / `threadKey` | function/field/variable | slack_channels.ts:65-182 | — |
| `pair` / `typed` | `slackTokens` / `unescapeSlack` | function | slack_chat.ts:66,74 | — |
| `RESTART as RESTARTED`, `RESTART`, `STALE_HERE` | `SLACK_RESTART_NOTICE`, `SLACK_STALE_NOTICE` | variable | slack_chat.ts:17,62-63 | Remove the import alias |
| `lux` / `hear` | `luxCommand` / `receiveFrom` | function | slack_chat.ts:266,289 | — |
| `now` / `ordered` / `track` | `runNow` / `runInOrder` / `trackWork` | function | slack_chat.ts:235-250 | `now` reads as a clock |
| `unbutton` / `unslip` / `submitted` | `removeButtonsOf` / `removeSlipButtons` / `rejectReasonSubmitted` | function | slack_chat.ts:325,414,424 | — |
| `posted` / `Posted` | `slipMessages` / `SlipMessage` | field/type | slack_chat.ts:55,121 | — |
| `p: Interactive` | `payload` | parameter | slack_chat.ts:317-451 | — |
| `text` / `plain` | `plainText` / `withoutChannelPings` (exported) | function | slack_out.ts:10-12 | `text` collides ×3 |
| `buf` / `blank` / `md` / `doing` / `armed` / `turnAt` | `partialLine` / `lastLineBlank` / `markdown` / `currentTool` / `interruptArmedAt` / `turnStartedAt` | field | tui/chat.ts:35-55 | — |
| `write` | `printOut` | field | tui/chat.ts:55 | — |
| `fresh` / `put` / `emit` / `step` | `newLines` / `showLines` / `showStreamed` / `applyMessage` | function | tui/chat.ts:107-337 | — |
| `own` / `dock` | `ownCommands` / `slipDock` | field | tui/chat.ts:31-32 | — |
| `events` / `read` | `sseData` / `parseReply` | function | tui/client.ts:66,103 | — |
| `Sending` / `Answer` | `SendOptions` / `SlipAnswer` (exported) | type | tui/client.ts:45-56 | — |
| `verbOf` / `keep` / `typed` / `drawn` | `typedVerb` / `syncWaiting` / `takeTyped` / `shownSlips` | function/field | tui/dock.ts:24-186 | — |
| `OWN` / `ago` / `saved` / `pick` | `OWN_COMMANDS` / `relativeTime` / `exportToFile` / `pickModel` | variable/function | tui/own.ts:12-162 | — |
| `rl` / `up` / `NL` / `Sink` | `lineEditor` / `cursorUp` / `CRLF` / `NullOutput` | field/function/class | tui/screen.ts:80-117 | — |
| `Md` / `cells` / `width` / `clip` / `frame` / `human` | `MarkdownPainter` / `cellWidth` / `textWidth` / `clipToCells` / `slipFrame` / `humanLines` (exported) | class/function | tui/style.ts | — |
| `EditorChat` | `EditorConversation` | class | editor/chat.ts:72 | One per Copilot conversation |
| `about` / `it` / `Step` / `Job` / `together` | `toolNote` / `steps` / `TurnStep` / `TurnJob` / `allOf` | field/type/function | editor/chat.ts:66-114 | — |
| `c: Completion`, `rid`, `p_`, `c_`, `hit`, `u` | `request`, `responseId`, `promptTokens`, `completionTokens`, `turn`, `usage` | variable | editor/chat.ts:268-505 | — |
| `chunk` / `watched` / `lend` | `completionChunk` / `followedFeatures` / `toolkitFor` | function | editor/chat.ts:254-332 | — |
| `Bridge` / `last` / `take` | `EditorCallRelay` (exported) / `lastCallAtMs` / `takeSettled` | class/field/function | editor/tools.ts:87-120 | — |
| `WAIT` / `ASK` / `NAME` | `EDITOR_CALL_WAIT_MS` (exported) / `ASK_MODE_TOOLKIT` (exported) / `TOOL_NAME` | variable | editor/tools.ts:34,124,77 | — |
| `wrapped` / `swap` / `term` / `fns` / `fileIn` | `wrapAsEditWrite` / `replaceWholeFile` / `terminalTools` / `tools` / `pathArgument` | function/variable | editor/tools.ts:66-309 | — |
| `text` / `request` / `winParts` | `messageText` (exported) / `userWords` / `windowsPathParts` | function | editor/messages.ts:34,46,68 | — |
| `WORDS` / `text` / `fid` | `PICKER_WORDING` / `stringOrEmpty` / `featureId` | variable/function | editor/picker.ts:40,160,107 | — |
| `editor/chat.ts` | `editor/endpoint.ts` | file | src/ui/editor/ | It holds `EditorEndpoint`; two `chat.ts` files in the area |
| `tui/chat.ts` | `tui/terminal_chat.ts` | file | src/ui/tui/ | Same |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
| --- | --- | --- |
| chat_apps/chat_bridge.ts:22-24 | `chat` is `<name>:<chat>`, `who` is the name now | `type ChatKey = \`${string}:${string}\``; field `senderName` |
| chat_apps/chat_bridge.ts:350-352 | The flusher is not awaited because a send in flight has no signal | A line in `docs/architecture/chat-apps.md`; method `stopFlushingWithoutWaiting()` |
| chat_apps/chat_bridge.ts:366 | A DM is the only chat proven to be the user's (company server) | `bindDmToUser(chat, user)`, and a test |
| chat_apps/chat_bridge.ts:371 | A Reject reason can only be the owner's | `if (member) this.forgetPendingReject(chat)`, plus a test |
| chat_apps/chat_bridge.ts:387 | `/btw` reads and writes nothing, so every seat may ask | A column `aside: true` in `SEATS` (`chat/seats.ts`) |
| chat_apps/telegram_chat.ts:28 | The draft refresh is in seconds; Telegram shows a draft for 30 s | `DRAFT_REFRESH_MS = 20_000`, `TELEGRAM_DRAFT_LIFETIME_MS = 30_000` |
| chat_apps/telegram_chat.ts:162 | A private chat's id equals the user's id (`allowed(s.chat.id)`) | `userOfPrivateChat(chatId)` |
| chat_apps/telegram_chat.ts:297 | Two answers share a row; three have long labels | `BUTTONS_PER_ROW = 2` |
| chat_apps/discord_chat.ts:76 | Message type 0 is a message, 19 a reply | `MESSAGE_TYPE = { default: 0, reply: 19 }` |
| chat_apps/discord_chat.ts:102-103 | The bit meanings of `PERMISSIONS` | `PERMISSION = { viewChannel: 1n << 10n, … }`, then OR them |
| chat_apps/discord_chat.ts:206-209 | 4014 means the Message Content intent is refused | `CLOSE_DISALLOWED_INTENTS = 4014` |
| chat_apps/discord_chat.ts:222-226 | An interaction is not awaited: Discord wants an answer within 3 s | `INTERACTION_DEADLINE_MS` and a test that a slow message does not delay a button |
| chat_apps/slack_chat.ts:61 | Slack keeps a message starting with `/` for itself | `restartNotice("/lux ")` (F13) |
| chat_apps/slack_chat.ts:214-219 | Slack wants the ack within 3 s, and `trigger_id` lives 3 s | `ACK_DEADLINE_MS`; `runNow` vs `runInOrder` names |
| chat_apps/slack_chat.ts:269,352 / slack_channels.ts:211 | A DM id starts with `D` | `isDmChannel(id)` in one place |
| chat_apps/slack_chat.ts:397 | A modal title is at most 24 characters | `MODAL_TITLE_MAX = 24` |
| chat_apps/slack_out.ts:21 | A stream's message takes no blocks, so Stop is a message of its own | Field `stopMessageTs` and a line in `chat-apps.md` |
| chat_apps/slack_channels.ts:9 | `LOOKUP_RETRY` is in ms | `LOOKUP_RETRY_MS` |
| chat_apps/slack_channels.ts:217 | Slack sends `app_mention` and `message` for one ts | `seenMessages` name + a test |
| chat_apps/guest_limiter.ts:10-13, 15 | Limits per UTC day, kept in memory (a restart resets them) | `MS_PER_DAY`; a line in `chat-apps.md` |
| chat_apps/outbox.ts:150 | A slip posted before a restart is rebound, not sent twice | Test `test_a_slip_posted_before_a_restart_is_not_sent_again` |
| chat_apps/outbox.ts:225 | A failed flush drops its text and slips, with no retry | A line in `chat-apps.md` |
| chat_apps/slip_book.ts:38 | Unsaved slips do not survive a restart | A line in `chat-apps.md` |
| chat_apps/bot_file.ts:38-50 | `owner: null = none`, `requests` 20 at most, the `channels`/`users`/`chats` semantics | Types: `owner: Id \| null` documented by name `ownerOrNone`; `MAX_REQUESTS` already exists; `chats: Record<ChatKey, AppUserId>` |
| chat_apps/chat_commands.ts:11 | `DIGITS` is ASCII only | `ASCII_DIGITS` |
| tui/chat.ts:367 | `watchFeatures` must run before reading the slips | Method `followFeaturesThenResync`, or a test of the order |
| tui/chat.ts:522-523 | Two `chats()` round-trips flush the stream | `drainStream()` (F47) |
| tui/client.ts:24-29 | Every server text passes `parseServer` so no escape reaches the terminal | Name `parseStrippingControls`; the test already in `tui.test.ts` |
| tui/screen.ts:25 | readline's `line`/`cursor` are written though typed read-only | Type name `WritableLineEditor` |
| tui/screen.ts:93 | `\x1b[0A` would move one row | Test of `cursorUp(0) === ""` |
| tui/screen.ts:236-237 | A line filling its last row needs one more cell | `const WRAP_PAD = " "` with a named condition `fillsLastRow` |
| tui/screen.ts:335-336 | `\r\n` of one Enter arrives as two keys within 80 ms | `CRLF_PAIR_MS = 80` |
| tui/style.ts:39-44 | Only `Lines` writes a tool line, since `unmark` rewrites look-alikes | A test in `tui_style.test.ts` that prose starting with `` `[+] `` is not painted |
| editor/chat.ts:194, 225 | A coder run can outlast 900 s; a human's review resets it | `TURN_SILENCE_LIMIT_MS`, `resetSilenceLimit()` |
| editor/chat.ts:424 | Copilot logs `\r` as bad JSON | `COPILOT_SSE_SEPARATOR = "\n"` |
| editor/chat.ts:439-440 | `for await` would close `t.it` when left | Test that a turn goes on after `tool_calls`; method `nextStep(turn, signal)` |
| editor/chat.ts:462 | Copilot paints a big delta in one go | `CHUNK_CHARS` with a line in `vscode.md` (F1) |
| editor/tools.ts:53-56 | Edits go one per call: the owner's decision of 2026-11-11 | `docs/architecture/vscode.md` |
| editor/tools.ts:64-66 | The `ALLOWED` names are Copilot 0.73's | `docs/architecture/vscode.md` and `COPILOT_TOOL_NAMES_VERSION` |
| editor/tools.ts:77 | 64 minus `mcp__luxebots__` | `64 - MCP_PREFIX.length` (F50) |
| editor/tools.ts:107-110 | Reads arrive ~0.3 s apart (measured) | `CALL_SETTLE_MS = 500` |
| editor/messages.ts:116-121 | Two conversations opened with the same words share a chat | `docs/architecture/vscode.md` |
| editor/picker.ts:33 | `data` is the spec as given: the one cast | `isSpecData(data)` type guard |

## Performance candidates
| file:line | why hot | what is wasted | change | expected gain | risk |
| --- | --- | --- | --- | --- | --- |
| editor/chat.ts:459-464 | Every streamed editor reply | 10 ms sleep + one SSE chunk + `JSON.stringify` per word | Chunk by line or ≤200 characters, no sleep | A 1,000-word answer arrives ~10 s sooner; ~95% fewer writes | Copilot's painting looks chunkier |
| chat_apps/outbox.ts:129-140, 217 | Every message on every project channel (every trace delta), ×3 bridges, built at `cli.ts:281-283` | Three queue wakeups + `take` per message when no chat app is connected | Follow projects only while `sending()`; stop on drop | Zero bridge work per delta on installs without chat apps | Output of a turn that runs while the bot is off is not buffered for a later reconnect |
| chat_apps/outbox.ts:112-126, 219-229 | Flush every second over all outs | Unbounded `outs` (one `Lines` each), scanned every second | Evict idle outs after a flush | Memory and per-second scan bounded by live chats | A chat's `Lines` watch list rebuilds on its next message |
| editor/chat.ts:314 | Every Copilot conversation | `EditorChat` kept forever | Bound with `dropOldest` | Bounded memory | A very old conversation loses its offered tools until its next request |
| editor/messages.ts:34 (callers chat.ts:303-304, 535, 562, 590, 597) | Every editor request (whole history resent) | ~6 passes of `text()` + regex over every message | Compute texts once per request | ~6× less parsing on long histories | None |
| chat_apps/slip_book.ts:15 | Each `decision` message (×saved slips ×3 bridges), each rebind and restore | Synchronous `realpath` walks | Cache `repoKey` per `Project` | Removes sync file-system calls from the pump path | A repo moved while running keeps its old key |
| editor/chat.ts:200-214 | Every 100 ms per open editor turn | Controller + timer + `AbortSignal.any` + spread of `fids` per tick | `AbortSignal.timeout`, and `busy()` only when idle | Fewer allocations, less GC on long turns | None |
| chat_apps/chat_bridge.ts:373 | Every incoming message with images | Downloads for commands, secret refusals and Reject reasons | Download in `speak` only | Up to 4×5 MB saved per such message | None |
| chat_apps/bot_file.ts:302-307 | `knock`, `bind`, `saveSlip`, `dropSlip` (per slip sent and per answer) | Sync non-atomic write of the whole file | `writeJson` (still sync, atomic); skip the write when nothing changed (`dropSlip` already does) | Safety more than speed | None |
| editor/tools.ts:261, 270 | Each wrap-mode `replace_all` | Two sync reads of the same file | Read once | Half the I/O; no race | None |
| chat_apps/guest_limiter.ts:46 | Every guest message | Copy of `active` | Iterate the map directly | Trivial | None |
| tui/client.ts:72-78 | Every SSE chunk of the terminal chat | Regex search restarted from 0 and `buffer.slice` per event: quadratic in events per chunk | Scan with `indexOf` from the last position | Linear parsing on bursty deltas | None |

## Keep
- `ChatBridge` as a Template Method with abstract hooks (`sendText`, `writing`, `sendSlip`, `connect`, `parseUser`): a new app is one subclass (`cli.ts:280`).
- `LETTERS` + `choices` + `verbOf` (`chat_bridge.ts:46-57`): one table for button ids, read back by every transport.
- `ChatCommands.table` (`chat_commands.ts:53-75`) and `BotAdmin.table` (`bot_admin.ts:189-232`): commands as data with arity and availability.
- `WORDS: Record<SlipKind, …>` (`editor/picker.ts:40-70`): what differs by slip kind is in one table, and a missing kind is a compile error.
- `SlipBook` with saved slips and `rebind` (`slip_book.ts:126-141`): buttons survive a restart and are never sent twice.
- `plainLinks` (`outbox.ts:36-48`): masked links made visible, code left alone, idempotent.
- `parseServer` (`tui/client.ts:30-32`): the one place terminal control characters are stripped.
- `secretRefusal` on every inbound path (`chat_bridge.ts:426`, Discord and Slack modals, `editor/chat.ts:540`), and `allowed_mentions: { parse: [] }` / `plain()` so a reply cannot ping a channel.
- `bounded.ts` caches in Slack's routing, and `LiveMessage.due` as the one edit-rate rule (extend it, do not copy it).
- The ports: `Hub`, `DiscordOutHost`, `SlackOutHost`, `ChannelHost`, `DockHost`, `OwnHost` and injected `clock`/`bot`/`rest`/`gateway`/`socket` factories make every transport testable without the network.
- Style is pure (`tui/style.ts`) and with `color` off writes no escape at all.
