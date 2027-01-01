# Design: Multi-Machine Mobile Web App (Phase 1)

**Date:** 2026-12-31
**Status:** Ready for approval (passed builder check)
**Context:** Phase 1 of a two-phase SDLC delivery for a pocket Orca-style mobile web app for `luxebots`. Phase 1 delivers the standalone `mobile/` PWA, multi-machine fleet overview, fast low-typing task dispatch, live chat/stream steering, and yellow-slip diff approvals against existing backend APIs over HTTPS (supporting PCs running the installed Electron desktop `.exe` app as well as CLI installs). Phase 2 layers QR pairing, device management, and end-to-end encryption (E2E) behind the transport seam fixed in this document.

---

## 1. Purpose and Rationale

Today `luxebots` runs as a personal desktop/local server on each computer (`127.0.0.1:8765`), and its web UI (`ui/`) is a desktop multi-pane workspace (Monaco file editor, 3D Office, Canvas, Git graph, Settings) bound to a single machine. A developer working across multiple computers (home desktop, office workstation, laptop) has no single mobile surface to check which projects across those machines are running or waiting for approval, dispatch a new task to a specific computer, or approve changes while away from the desk.

This design solves that by adding a standalone **`mobile/`** extension module:
1. **One deployed HTTPS PWA, many computers:** A lightweight static React + Vite PWA deployed once to an HTTPS server connects directly to multiple `luxebots` machines over private HTTPS endpoints (e.g. Tailscale Serve or a reverse proxy on a private network) — no central relay server to run or maintain.
2. **100% reuse of existing backend APIs:** Every project, chat, slip, diff, feature, and live stream call goes to the existing `src/ui/routes/*` endpoints using the existing `x-luxebots-repo` per-request header, so mobile browsing never flips the active project on the desktop app.
3. **Thumb-first, low-typing ergonomics:** Mobile interactions are designed around phone keyboard constraints — one-tap navigation, tap chips for agent mode/worktree/model/effort, collapsible tool traces, vertical unified diffs, and quick-reason chips when rejecting slips.
4. **Phased security seam:** Per the owner's decision, Phase 1 ships the full working app first and defers E2E encryption and QR device pairing to Phase 2. Every network call in `mobile/` goes through a narrow `MachineTransport` port so Phase 2 drops in E2E encryption without rewriting any UI or state module.

---

## 2. Scope

### Goals (Phase 1)
- Create a standalone `mobile/` extension module at the repository root (beside `ui/` and `desktop/`), with its own `package.json`, `tsconfig.json`, and `vite.config.ts`, building static PWA assets to `mobile/dist/`.
- Manage multiple `luxebots` machines on the phone (add by HTTPS URL + optional nickname, auto-detect machine hostname via `GET /api/status`, edit nickname, remove machine, independent online/offline health).
- Deliver 4 core mobile workflows:
  1. **Fleet Hub (Machines & Projects):** All saved machines (online/offline), their projects with project tint tiles, running-agent counts, waiting-slip counts, and a top "Waiting for you" jump strip aggregating pending slips across all online machines.
  2. **Project Tasks & Quick Dispatch:** Task list per `(machine, project)` grouped as `Needs you`, `Working`, `Today`, `Yesterday`, `Earlier`, plus a bottom-anchored **New task** composer with tap chips for target machine/project, `One agent` vs `Whole team`, `Own copy` vs `In folder`, `Model`, and `Effort`.
  3. **Live Chat & Steering:** Real-time `fetch`-based SSE streaming per `(machine, project)`, transcript with collapsible tool steps and subagent status, live steering into running turns, follow-up queue, image attachment (respecting `MAX_IMAGES` / `MAX_IMAGE_BYTES`), and Stop.
  4. **Slips & Vertical Diff Approval:** Yellow folded-paper slip sheet for gate, change, and tool slips; phone-native single-column unified diff with file tabs for `One agent` chat `change` slips (while `Whole team` `gate:change` slips show their text summary like desktop); 1-tap option pills for `spec` open questions (`SpecData.questions`, no raw JSON editing); 1-tap Approve (including copy target `folder` / `pr` / `mix` and tool scope `once` / `chat`), Reject with quick-reason chips, and 1-tap `Retry` / `Fix` / `Cancel` recovery buttons on halted or failed features.
- Add minimal, opt-in backend + desktop-UI support for Phase 1 (working directly with the Electron desktop `.exe` app without restarting it):
  - Persisted opt-in remote access config in `settings.json` (`remote: { on, origins }`), toggled live inside the desktop app via **Settings › Connections › Mobile access** or `/settings remote on <origin>` / `/settings remote off` (plus optional `--remote <origin>` CLI override). Zero changes needed to `desktop/main.ts` or `desktop/core.ts`.
  - Add `running: number` to `ProjectRow` (`GET /api/projects`) and `host: string` to `StatusBody` (`GET /api/status`).
- Share `src/core/wire.ts` types and pure logic modules from `ui/src/` (`md.ts`, `feed.ts`, `blocks.ts`, `slips.ts`, `chats.ts`, `stage.ts`, `fmt.ts`, `projects.ts`, `api.ts`, `dock.ts`, `steer.ts`, `tools.ts`) without copying logic.
- Reuse Lucide SVG icons and agent faces from `ui/public/assets/` without duplicating asset files in git.
- Fix the Phase 2 security seam (`MachineTransport` interface, reserved `#pair=` route prefix, and server remote-middleware boundary).

### Non-Goals (Out of Scope for Phase 1)
- **E2E encryption, QR pairing, device key store, and local-route lockdown:** Deferred to Phase 2 (section 9 fixes the exact join points).
- **Central relay / hub server:** Rejected in favor of direct per-machine HTTPS connections (Approach A).
- **Desktop-heavy panes on mobile:** Monaco code editor, 3D Office, Canvas, full Git branch/commit graph, Memory editor, Routines UI, raw JSON editing of specs/plans on slips, feature-level task diff endpoints (Phase 1 uses existing `GET /api/changes/diff` for chat `change` slips only), and full Settings/Connections pages (slash commands typed in chat still work as text).
- **Native mobile binaries (Capacitor / React Native) and server-side Web Push:** Phase 1 is a standard installable PWA.
- **Multi-user Company Server (`luxebots serve`) administration:** Phase 1 targets personal installs on the owner's machines (an optional Bearer token field on `DirectTransport` is kept simple for future compatibility).
- **Adding new project folders remotely from the phone:** Projects are added on the PC; the phone lists projects already known on each machine.

### Anti-Goals (Must Never Happen)
- **Never weaken default localhost-only security:** When remote access is off (the default), `OwnHostOnly` and `SameOrigin` behave identically to today and every existing security test passes unchanged. When remote access is enabled, explicit allowed origins are required (never silently reflecting arbitrary origins) and loopback same-origin requests remain allowed so the desktop app itself never breaks.
- **Never hijack the desktop app's active project:** Mobile requests must NEVER call `POST /api/project` to switch server-side state; every project-scoped request sends the `x-luxebots-repo` header.
- **Never copy wire types or pure UI logic:** `mobile/` imports types from `src/core/wire.ts` and pure modules from `ui/src/`.
- **Never install unapproved third-party packages:** `mobile/package.json` uses only packages already present in `ui/package.json` (`react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `typescript`, `@types/react`, `@types/react-dom`) — zero Monaco, zero Three.js, zero new dependencies.
- **Never break visual rules:** Dark warm shell by default, no violet, gold accent strictly for the human side, yellow folded-paper slip as the single loud element, Lucide SVGs only (no emoji or Unicode symbol icons), no "Claude" in product or feature names.

---

## 3. Global Constraints & Repository Standards

All work strictly follows `CLAUDE.md` and `docs/standards.md`:
- **Runtime & TypeScript:** Node.js ≥ 24 (server runs `.ts` directly, no server build step). TypeScript `strict`, `erasableSyntaxOnly` (no `enum`, no `namespace`, no parameter properties), `verbatimModuleSyntax` (`import type`), explicit `.ts` import extensions.
- **Formatting & Linting:** Biome (`npm run lint`), 2-space indent, 100-column width, LF line endings (`.gitattributes`).
- **Layer Rule (`tests/layers.test.ts`):** Every `src/` module imports only from inner layers; no same-layer sibling imports except inside `memory`, `orchestrator`, `ui` packages. Any new `src/` module is registered in `LAYERS`, `CLAUDE.md`, and `docs/architecture/core.md`.
- **Naming Conventions:** Server files `snake_case.ts`; React components `PascalCase.tsx`; pure web modules `lowercase.ts`; classes/types `PascalCase` nouns (no `Manager`, `Helper`, `Util`); wire/disk fields `snake_case`; tests `test_<behaviour_sentence>`.
- **Testing:** `node:test` offline only, zero network calls, fakes live beside interfaces (`FakeMachineTransport`), table-driven tests for pure modules, scenario tests for flows.
- **Language:** All code, comments, JSDoc, specs, architecture docs, and UI text in English.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| --- | --- | --- | --- |
| **A: Standalone `mobile/` HTTPS PWA + Direct HTTPS per PC** | Dedicated React + Vite PWA in `mobile/` deployed as static files on HTTPS; talks directly to each PC's HTTPS endpoint (Tailscale Serve / reverse proxy) using existing `/api/*` routes with `x-luxebots-repo`. Phase 2 drops E2E + QR pairing behind `MachineTransport`. | Zero relay server to operate; tiny mobile bundle (no Monaco/Three.js); 100% reuse of backend routes; clean separation from desktop panes. Requires each PC to have an HTTPS address reachable by the phone (e.g. Tailscale Serve). | **Chosen** |
| **B: Standalone `mobile/` PWA + Zero-Knowledge Relay Server** | Same `mobile/` PWA + E2E, plus a hosted WebSocket relay forwarding opaque encrypted frames so PCs make outbound connections without per-PC HTTPS setup. | Works behind arbitrary NAT with zero Tailscale/tunnel config per PC, but requires developing, hosting, and monitoring a stateful relay service. | Rejected |
| **C: Extend Existing `ui/` with Multi-Machine Mobile Mode** | Add multi-machine switching and mobile screens inside `ui/`. | Reuses existing React components directly, but `ui/` is architected around single-origin desktop panes (`PaneArea`, `EventSource`, Monaco, Three.js); mixing multi-machine mobile navigation and low-typing UX into it creates tangled state and heavier bundles. | Rejected |

**Phasing decision (owner-directed):** Build the full mobile application and multi-machine workflows first (**Phase 1**), with clean transport/middleware boundaries, then layer pairing and E2E security (**Phase 2**) as the next iteration.

---

## 5. Tech Stack & Repository Layout

### Stack
- **Server (`src/`):** Node.js ≥ 24, TypeScript, `node:http`, `node:os` (existing runtime, zero new dependencies).
- **Mobile PWA (`mobile/`):** React 19, TypeScript 5.7+, Vite 6, plain CSS using the `luxebots` design token system, `manifest.webmanifest`, and a minimal offline-shell Service Worker (`public/sw.js`).
- **Tests:** `node:test` (`tests/mobile_remote.test.ts` for backend, `tests/mobile/*.test.ts` for mobile pure modules).

### Directory Structure

```
mobile/
  package.json            # react, react-dom, vite, @vitejs/plugin-react, typescript, @types/react(-dom)
  tsconfig.json           # strict, erasableSyntaxOnly, verbatimModuleSyntax, noEmit
  vite.config.ts          # builds to mobile/dist; copies/serves ui/public/assets without duplicating in git
  index.html              # viewport-fit=cover, Be Vietnam Pro + JetBrains Mono fonts, manifest link
  public/
    manifest.webmanifest  # standalone PWA metadata, dark theme color #161513, luxebots icon
    sw.js                 # caches app shell assets only; never caches /api/* requests
  src/
    main.tsx              # mounts App, applies saved theme, registers service worker
    App.tsx               # top-level shell: hash router, Fleet provider, active ProjectSession
    machines.ts           # pure: Machine, MachineStore (Storage port), URL normalization
    transport.ts          # MachineTransport port, DirectTransport (fetch + SSE parser), FakeMachineTransport
    fleet.ts              # pure: multi-machine polling, FleetSnapshot, UrgentItem aggregation
    session.ts            # pure: active (machine, repo) state, stream handler map, reconnect backoff
    dispatch.ts           # pure: quick-task defaults, chat ID generation, reject-reason presets
    nav.ts                # pure: hash route parser/builder (reserves #pair= for Phase 2)
    styles/
      tokens.css          # shared luxebots dark/light tokens + mobile safe-area & touch-target tokens
      mobile.css          # bottom-anchored shell, sheets, vertical diff, yellow folded slip, composer
    components/
      Icon.tsx            # Lucide SVG mask icon (reuses /assets/icons/*.svg)
      Face.tsx            # Agent face avatar + status dot (reuses /assets/faces/*)
      FleetHub.tsx        # Screen 1: Urgent slip strip + Machine -> Project rows + Add machine
      MachineModal.tsx    # Bottom sheet: add/edit/remove a machine (URL + optional nickname + probe)
      TaskList.tsx        # Screen 2: Grouped task list for (machine, project) + New task trigger
      QuickDispatch.tsx   # Screen 3: Bottom sheet/view for fast 1-tap task dispatch
      ChatView.tsx        # Screen 4: Header, Way bar, transcript, tool steps, slip dock, composer
      SlipSheet.tsx       # Screen 5: Yellow paper slip + vertical unified diff + quick approve/reject
      VerticalDiff.tsx    # Phone-native single-column unified diff with file selector pills
      Composer.tsx        # Thumb-anchored input: steer/follow-up, image attach, stop
```

### Shared Code & Asset Reuse Strategy
- **Types:** `mobile/src/` imports wire types directly via `import type { ... } from "../../src/core/wire.ts"`.
- **Pure logic:** `mobile/src/` imports pure modules directly from `../../ui/src/` (`api.ts`, `blocks.ts`, `chats.ts`, `compose.ts`, `dock.ts`, `feed.ts`, `fmt.ts`, `md.ts`, `projects.ts`, `sending.ts`, `slips.ts`, `stage.ts`, `steer.ts`, `tools.ts`, `types.ts`). None of these import React, Monaco, or Three.js, so Vite tree-shakes them into a tiny bundle and `node:test` runs them directly.
- **Static assets (`ui/public/assets/`):** `mobile/vite.config.ts` serves `../ui/public/assets` at `/assets` in dev and copies `ui/public/assets` into `mobile/dist/assets` on build (a tiny Vite plugin in `vite.config.ts`, ~20 lines, zero extra packages). `mobile/public/` holds only `manifest.webmanifest` and `sw.js`.
- **Biome & TypeScript checks:** Root `biome.json` includes `mobile/src` and `tests/mobile` (or root check covers `mobile/`), and `cd mobile && npm run build` runs `tsc --noEmit && vite build`.

---

## 6. Backend Architecture & Minimal Phase 1 Changes (`src/` and Desktop Settings UI)

### Module & Layer Map (`tests/layers.test.ts`)

No new layer is added; every change stays within existing layer boundaries. Because `desktop/core.ts` runs `src/cli.ts` directly and reads `<home>/settings.json`, storing remote access in `Settings` makes it work seamlessly in the installed Electron `.exe` app with zero changes to `desktop/main.ts` or `desktop/core.ts` and no restart required:

| Module | Layer (0-indexed) | Change |
| --- | --- | --- |
| `src/core/wire.ts` | 0 | Add `running: number` to `ProjectRow`; add `host: string` to `StatusBody`; add `remote: { on: boolean; origins: string[] }` to `SettingsStatus`. |
| `src/core/settings.ts` | 4 | Persist optional `remote?: { on: boolean; origins: string[] }` in `<home>/settings.json` with `remote()` (`{ on: boolean; origins: readonly string[] }`) and `setRemote(on: boolean, origins?: readonly string[])`. |
| `src/chat/turns.ts` | 4 | Add `activeCount(): number` returning `this.handles.size`. |
| `src/ui/http.ts` | 16 (`ui`) | Add `RemotePolicy` (`() => { on: boolean; origins: readonly string[] }`) and `RemoteGate(policy, next)` middleware replacing bare `OwnHostOnly(SameOrigin(next))` on personal installs: when `policy().on` is `false`, delegates strictly to `OwnHostOnly(SameOrigin(next))`; when `true`, allows loopback same-origin requests AND configured CORS origins (handling `OPTIONS` preflight). |
| `src/ui/server.ts` | 16 (`ui`) | Add `readonly remote?: RemotePolicy` to `AppOptions`. On personal installs (`users === null`), wrap `router` with `RemoteGate(remote ?? OFF, router)` (Phase 2 replaces the remote branch with the E2E gate while keeping all original `/api/*` routes strictly local-only). |
| `src/ui/projects.ts` | 16 (`ui`) | Extend `Server` with `readonly host?: string`. Update `Projects.list(user)` to include `running` (sum of `p.turns.activeCount()` and active working features for built projects, `0` when not built). |
| `src/ui/routes/chat.ts` | 16 (`ui`) | Include `host: s.host ?? hostname()` in `GET /api/status`. |
| `src/ui/commands/setup.ts` | 16 (`ui`) | Extend `/settings` with `/settings remote on <origin...>` and `/settings remote off` (persists to `Settings`, takes effect immediately; validates each origin is `https://...`, `http://localhost...`, `http://127.0.0.1...`, or explicit `*` dev wildcard). |
| `src/cli.ts` | 16 (`ui`) | Wire `remote` policy from `Settings` (with optional CLI override `--remote <origin>` repeatable / `--host <addr>` default `"127.0.0.1"`). Print a clear stderr notice when remote mode is enabled at startup reminding the owner that Phase 1 remote mode is unauthenticated until Phase 2 E2E is added. |
| `ui/src/components/Connections.tsx` | Desktop Web UI | Add a compact **Mobile access** folded card (personal install only) showing On/Off state, an allowed mobile web-app origin field (e.g. `https://mobile.example.com`), Save/Turn on/Turn off buttons (sending `/settings remote ...` via `POST /api/settings`), and a note explaining how to expose `127.0.0.1:8765` via Tailscale Serve / reverse proxy. |

### CORS & Origin Behavior (`RemoteGate` in `src/ui/http.ts`) *(Design Call)*
- **Remote off (default):** `policy().on === false` delegates directly to `OwnHostOnly(SameOrigin(next))` — zero behavioral change from today.
- **Remote on (`policy().on === true`):**
  - **Loopback always preserved:** Requests with no `Origin` header (curl/TUI/VS Code) or a loopback same-origin `Origin` (`127.0.0.1`, `localhost`, `[::1]` matching `req.headers.host`) ALWAYS pass so the Electron desktop window and local browser UI on `127.0.0.1:8765` never get rejected.
  - **Explicit allowed origins (no silent wildcard):** Cross-origin requests must match an entry in `policy().origins` (exact origin match, or `*` only if the owner explicitly configured `*` for local development). Any non-matching cross-origin request returns `403 { "error": "origin not allowed" }`. This prevents random websites open in the PC's own browser from issuing CSRF `POST /api/lobby` requests even before Phase 2 E2E lands.
  - **CORS response headers on allowed cross-origin requests:**
    - `access-control-allow-origin: <origin>`
    - `access-control-allow-methods: GET, POST, DELETE, OPTIONS`
    - `access-control-allow-headers: content-type, authorization, x-luxebots-repo`
    - `access-control-max-age: 86400`
    - `vary: Origin`
  - `OPTIONS` preflight with an allowed `Origin` returns `204 No Content` before reaching `router`.
  - Requests arriving through Tailscale Serve / reverse proxy carry a non-local `Host` header (e.g. `my-pc.tailnet.ts.net`); `RemoteGate` allows them when `policy().on` is `true` and the `Origin` check passes.

### Existing Backend API Endpoints Consumed by `mobile/`

All project-scoped calls send header `x-luxebots-repo: encodeURIComponent(repo)` so the PC's desktop UI active project is never disturbed:

| Endpoint | Method | Scoped by `x-luxebots-repo`? | Purpose in `mobile/` | Wire Type (`src/core/wire.ts`) |
| --- | --- | --- | --- | --- |
| `/api/status` | `GET` | Optional (yes inside project) | Machine health, `host`, `logged_in`, `flows`, `copies`, `rate_limit` | `StatusBody` |
| `/api/projects` | `GET` | No | List known projects with `waiting` and `running` counts | `ProjectRow[]` |
| `/api/chats` | `GET` | Yes | Task list for a project (`running`, `copy`, `title`, `updated`) | `Chat[]` |
| `/api/log?channel=<id>` | `GET` | Yes | Transcript history of one chat | `ChannelMsg[]` |
| `/api/stream` | `GET` | Yes | Live SSE event stream (`fetch` streaming, not `EventSource`) | `ChannelMsg` (per `data:` event) |
| `/api/lobby` | `POST` | Yes | Start new task (`mode`, `place`, `model`, `effort`), steer, queue follow-up, send `/command` | `{ ok: true }` |
| `/api/lobby/stop` | `POST` | Yes | Stop running & queued turns of a chat | `StopBody` |
| `/api/lobby/withdraw` | `POST` | Yes | Withdraw unread steer | `{ removed: boolean }` |
| `/api/queues` | `GET` | Yes | Queued follow-up cards per chat | `Record<string, QueuedMsg[]>` |
| `/api/queue/next` | `POST` | Yes | Resume paused follow-up queue | `{ ok: true }` |
| `/api/queue/take` | `POST` | Yes | Edit/remove/promote queued follow-up | `{ item: QueuedMsg \| null }` |
| `/api/slips` | `GET` | Yes | Waiting slips in the project | `SlipsBody` |
| `/api/slips/answer` | `POST` | Yes | Approve or reject any gate, change, or tool slip | `{ note: string }` |
| `/api/copy` | `POST` | Yes | Copy actions (`folder`, `pr`, `mix`, `discard`) | `{ note: string }` |
| `/api/changes?chat=<id>` | `GET` | Yes | Open change summary (files, checks verdict, cost) | `ChangeBody` |
| `/api/changes/diff?chat=<id>&file=<f>` | `GET` | Yes | Single-file unified diff for vertical mobile viewer | `ChangeDiffBody` |
| `/api/features` | `GET` | Yes | Feature state, stages, waiting gates, PR status | `FeatureSummary[]` |
| `/api/features/<id>/retry` | `POST` | Yes | 1-tap Retry on a `halted` or `ship_failed` feature | `{ ok: true }` |
| `/api/features/<id>/fix` | `POST` | Yes | 1-tap Fix on a `waiting_merge` feature with failed checks/conflicts | `{ ok: true }` |
| `/api/features/<id>/cancel` | `POST` | Yes | 1-tap Cancel on a `halted` or `ship_failed` feature (with confirm) | `{ ok: true }` |
| `/api/features/<id>/shots/<name>` | `GET` | Yes | QA screenshot fetched via `MachineTransport` blob URL | `image/png` |
| `/api/agents/stop` | `POST` | Yes | Stop an individual subagent or feature task | `{ ok: true; note: string }` |
| `/api/settings` | `GET` | No | Available models & efforts for the Quick Dispatch model picker | `SettingsStatus` |

*Note on QA screenshots & attachments:* Because cross-origin `<img>` tags cannot attach custom headers (`x-luxebots-repo` or future Phase 2 E2E envelopes), `MachineTransport` provides `blob(path, repo)` which fetches the image bytes and returns an object URL revoked on unmount.

---

## 7. Object-Oriented & Pure Module Design (`mobile/src/`)

Following `docs/standards.md` (SRP, OCP, LSP, ISP, DIP; no `Manager`/`Helper`/`Util` names; pure modules separated from React views):

### 7.1. `Machine` and `MachineStore` (`mobile/src/machines.ts`)

```ts
export interface Machine {
  readonly id: string;       // stable local id, e.g. 8 hex chars
  readonly name: string;     // user nickname, or server StatusBody.host on first probe
  readonly url: string;      // normalized origin + optional base path, no trailing slash
  readonly added_at: number; // unix seconds
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
```

- `normalizeMachineUrl(raw: string): string | null` — trims input, prepends `https://` when scheme is omitted, strips trailing `/`, allows `https:` anywhere and `http:` only for `localhost` / `127.0.0.1` / `[::1]` (local development), rejects everything else.
- `MachineStore` wraps an injected `KeyValueStore` (default `localStorage`, in-memory fake in tests) under key `"luxebots.mobile.machines.v1"`. Exposes `list()`, `get(id)`, `add(input)`, `rename(id, name)`, `remove(id)`. Rejects duplicate normalized URLs with a typed `MachineError`.

### 7.2. `MachineTransport` Port & Adapters (`mobile/src/transport.ts`)

The single network boundary between `mobile/` and any `luxebots` computer (and the exact Phase 2 E2E swap point):

```ts
export interface TransportRequest {
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly repo?: string;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
}

export interface StreamHandlers {
  readonly onMessage: (msg: ChannelMsg) => void;
  readonly onOpen?: () => void;
  readonly onError?: (err: string) => void;
}

export interface MachineTransport {
  readonly machine: Machine;
  request<T>(req: TransportRequest): Promise<Called<T>>;
  blob(path: string, repo?: string, signal?: AbortSignal): Promise<Called<Blob>>;
  stream(repo: string, handlers: StreamHandlers): () => void;
}
```

- **`DirectTransport`** implements `MachineTransport`:
  - Takes `{ machine, fetchFn?, token? }` (DI for offline tests).
  - Builds `${machine.url}${req.path}`, attaches `x-luxebots-repo: encodeURIComponent(req.repo)` when `repo` is provided, and `content-type: application/json` for bodies.
  - **`fetch`-based SSE reader (`parseSseStream`)**: Reads `res.body.getReader()`, decodes UTF-8 chunks incrementally, splits SSE frames on `\r\n\r\n` or `\n\n`, ignores `: ping` comments, parses `data:` lines into `ChannelMsg`, and calls `onMessage`. Using `fetch` instead of `EventSource` is required so `x-luxebots-repo` (and future Phase 2 `Authorization` / E2E payloads) travel cleanly on every stream connection.
  - Returns a `close()` function that aborts the underlying `AbortController`.
- **`FakeMachineTransport`** lives beside `DirectTransport` in `transport.ts` (LSP): records requests, serves scripted JSON/blob responses, and pushes synthetic `ChannelMsg` events into active streams for deterministic offline tests.

### 7.3. `Fleet` Multi-Machine Aggregator (`mobile/src/fleet.ts`)

Pure polling and state aggregation across `0..N` machines:

```ts
export type MachineHealth = "checking" | "online" | "offline";

export interface MachineSnapshot {
  readonly machine: Machine;
  readonly health: MachineHealth;
  readonly error: string | null;
  readonly status: StatusBody | null;
  readonly projects: readonly ProjectRow[];
  readonly updated_at: number;
}

export interface UrgentProject {
  readonly machine_id: string;
  readonly machine_name: string;
  readonly repo: string;
  readonly waiting: number;
  readonly running: number;
}

export interface FleetSnapshot {
  readonly machines: readonly MachineSnapshot[];
  readonly urgent: readonly UrgentProject[];
  readonly total_waiting: number;
  readonly total_running: number;
}
```

- `probeMachine(transport, now, timeoutMs = 5000): Promise<MachineSnapshot>` calls `GET /api/status` and `GET /api/projects` in parallel with `AbortSignal.timeout(timeoutMs)`. If either fails with status `0` or timeout, returns `health: "offline"` while preserving the machine's last known metadata and an actionable plain-language `error` (e.g. `"Could not reach machine. Check that luxebots is running with --remote."`).
- `pollFleet(transports, now)` runs `Promise.allSettled` across all machines so one sleeping computer never delays healthy computers.
- `buildFleetSnapshot(snapshots)` computes `total_waiting`, `total_running`, and sorts `urgent` (all projects with `waiting > 0`, highest waiting count first, then machine name).
- Polling cadence: every `10s` while the Fleet Hub is visible; paused when `document.hidden` is true and refreshed immediately on `visibilitychange` back to visible (saves phone battery).

### 7.4. `ProjectSession` (`mobile/src/session.ts`)

Manages the live state of the currently opened `(machine, repo)`:
- Loads initial lists in parallel via `MachineTransport.request`: `status`, `chats`, `slips`, `features`, `queues`, and (when a chat is selected) `log` and `changes`.
- Uses `Latest` (`ui/src/api.ts`) per load channel (`loadProject`, `loadChat`) so switching quickly from Machine A to Machine B drops any late reply from Machine A.
- Opens `transport.stream(repo, ...)` wrapped in an **exponential backoff reconnector** (`1s → 2s → 4s → 8s → 15s`, reset on first delivered frame, immediate retry on browser `online` event). On reconnect after a drop, triggers a full list resync (`chats`, `slips`, `features`, `queues`, active `log`, active `changes`) so no slip or turn completion is missed while the phone switched between Wi-Fi and 4G.
- Message dispatch uses a `Record<ChannelMsg["type"], Handler>` table (matching `ui/src/feedStream.ts` and OCP — no giant `switch`/`if` chain).
- Delegates transcript shaping, chat grouping, standing calculation, slip formatting, and send/steer/stop state transitions to the existing pure modules in `ui/src/` (`feed.ts`, `chats.ts`, `slips.ts`, `sending.ts`, `dock.ts`, `steer.ts`).

### 7.5. `QuickDispatch` & Presets (`mobile/src/dispatch.ts`)

Pure helpers designed specifically to cut typing on a phone keyboard:
- `newMobileChatId(randomBytes?)`: produces `web:<8hex>` matching desktop `ui/` chat ID format (`UiLog.chats()` requires `:` in chat IDs).
- `DispatchDefaults`: remembers the last chosen `{ mode, place, model, effort }` per `(machineId, repo)` in `KeyValueStore` so starting a new task defaults to the user's preferred workflow without re-selecting every time.
- `buildDispatchPayload(input)`: validates non-empty text or images, enforces `mode: "one"` when `status.flows === false` and `place: "folder"` when `status.copies === false`, returns `lobbyBody(...)`.
- `REJECT_PRESETS`: concise one-tap rejection chips (`"Fix failing checks"`, `"Keep changes smaller"`, `"Wrong approach, rethink"`, `"Wait, explain first"`) that populate or send a rejection reason without hunting on a small keyboard (user can still append/type custom text).

### 7.6. Hash Router (`mobile/src/nav.ts`)

Pure URL hash parser and builder (zero server-side rewrite rules needed on static HTTPS hosts):

| Hash | Route | Screen |
| --- | --- | --- |
| `#/` (or empty) | `fleet` | Fleet Hub (all machines & projects) |
| `#/m/<mid>/p/<encRepo>` | `project` | Project Tasks list |
| `#/m/<mid>/p/<encRepo>/c/<encChat>` | `chat` | Live Chat & Slips |
| `#/new` (optional `?m=<mid>&p=<encRepo>`) | `dispatch` | Quick Dispatch (new task) |
| `#pair=<payload>` | `pair_reserved` | Reserved for Phase 2 QR pairing deep links (Phase 1 shows a clean notice that pairing arrives in Phase 2) |

---

## 8. Mobile UI/UX Design Plan (`frontend-design` Two-Pass Process)

### Pass 1 — Visual System, Typography, Layout & Wireframes

#### Subject & Point of View
This is a **pocket dispatch deck** for a software engineer managing AI engineering teams across several computers. It is NOT a miniature desktop IDE and NOT an analytics dashboard. Its voice is calm, direct, operational, and human-centered: agents work quietly in the dark warm stone shell; only the human's decisions and prompts carry warmth (gold) and physical presence (the yellow folded paper slip).

#### Color Palette (6 Core Values, Inherited from `luxebots`)
- **Shell background (`--bg`):** `#161513` (dark warm charcoal; light theme `#e2ddd1`)
- **Card / sheet surface (`--surface`):** `#242320` (elevated `#2b2a26`, raised control `#353330`; light `#fffdf8`)
- **Primary text (`--fg`):** `#f7f3eb` (prose `#dfdacf`, secondary `#b3ada1`, muted `#979186`; light `#1f1b14`)
- **Human accent (`--accent`):** `#ffcb47` with `#2a1e00` ink — used **exclusively** for human actions and attention (Needs you badges, New task CTA, Send button, waiting ring).
- **Agent active (`--success`):** `#6fce8f` — used **exclusively** for running agents, passing checks, and diff additions.
- **Decision slip (`--paper`):** `#fff2c6` with `#2b2206` dark ink and `#e6c45e` folded corner — stays bright yellow paper in dark mode so pending approvals are unmistakable at arm's length.
- **Forbidden:** Zero violet anywhere (including project square tints, which reuse `HUES = [5, 28, 85, 140, 180, 215, 335]` from `ui/src/projects.ts`).

#### Typography
- **Interface & prose:** `Be Vietnam Pro` (weights 400, 500, 600; designed for clean Vietnamese diacritics and Latin legibility on high-DPI phone screens).
- **Paths, branch names, diffs, timers:** `JetBrains Mono` (weight 400, 500).
- **Scale & rules:**
  - Screen title: `18px` / `600`, sentence case, left-aligned.
  - Primary row / prose: `15px–16px` / `1.45` line-height.
  - Inputs & textarea: **`16px` minimum** (prevents iOS Safari automatic zoom-on-focus).
  - Meta / timestamps: `13px`, tabular numbers where counts appear.
  - No ALL-CAPS tracked eyebrows, no accented single-word headline tricks, no middle-dot metadata strings (`A · B · C` avoided in favor of clear spatial columns).

#### Layout Principles & Thumb Ergonomics
- **Viewport:** `height: 100dvh` with `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)`, plus `visualViewport` height tracking so the composer stays docked cleanly above the on-screen keyboard on iOS and Android.
- **Touch targets:** Minimum `44px × 44px` on every interactive control (`--touch-min: 44px`).
- **Left-aligned hierarchy:** All lists, headings, diffs, and transcripts are left-aligned; primary actions anchor to the bottom thumb zone.
- **Restrained motion:** Only responsive, state-confirming motion (sheet slide-up `180ms`, yellow slip reveal `180ms`, button press `scale(.97)` `90ms`); zero decorative entrance animations; full `prefers-reduced-motion: reduce` support.

#### ASCII Wireframes (390×844 Phone Viewport)

**1. Fleet Hub (`#/`)**
```
+---------------------------------------+
| [Mark] luxebots           [Theme] [+] |  <- compact 52px header
+---------------------------------------+
| +-----------------------------------+ |
| | [folded corner]                   | |  <- yellow --paper strip ONLY
| | 2 approvals waiting               | |     when total_waiting > 0;
| | work-pc / api-server ->           | |     one tap jumps straight to slip
| +-----------------------------------+ |
|                                       |
| work-pc                      Online   |  <- machine section header
| +-----------------------------------+ |
| | [AP] api-server         (2)  * 1  | |  <- tint tile, name, gold waiting
| | [LW] luxe-web                * 2  | |     pill, green running count
| +-----------------------------------+ |
|                                       |
| home-desktop                 Online   |
| +-----------------------------------+ |
| | [MB] mobile-app                   | |
| +-----------------------------------+ |
|                                       |
| old-laptop                  Offline   |  <- dimmed, tap to retry/edit
| Could not reach machine. Tap to retry |
|                                       |
+---------------------------------------+
|            [ + New task ]             |  <- bottom-anchored gold CTA
+---------------------------------------+
```

**2. Project Tasks (`#/m/:id/p/:repo`)**
```
+---------------------------------------+
| [<] [AP] api-server                   |  <- back to Fleet + project tile
|     work-pc                           |
+---------------------------------------+
| Needs you                             |
| +-----------------------------------+ |
| | (Face*) Fix OAuth token refresh   | |  <- gold dot on face
| |         Change ready to review 2m | |
| +-----------------------------------+ |
|                                       |
| Working                               |
| +-----------------------------------+ |
| | (Face*) Add rate limiter to /chat | |  <- green dot on face
| |         Writing code           1m | |
| +-----------------------------------+ |
|                                       |
| Today                                 |
| +-----------------------------------+ |
| | (Face ) Refactor webhook parser   | |  <- hollow dot
| |         From VS Code          3h  | |
| +-----------------------------------+ |
|                                       |
+---------------------------------------+
|            [ + New task ]             |  <- pre-filled with this machine+repo
+---------------------------------------+
```

**3. Quick Dispatch Sheet (`#/new`)**
```
+---------------------------------------+
| New task                          [x] |
+---------------------------------------+
| Target                                |
| [ work-pc / api-server v ]            |  <- 1-tap machine+project picker
|                                       |
| Who                                   |
| [ One agent ]  [ Whole team ]         |  <- segmented tap chips
|                                       |
| Where                                 |
| [ Own copy ]   [ In folder ]          |  <- disabled if !status.copies
|                                       |
| Model                                 |
| [ Auto v ]     [ Medium v ]           |  <- remembered per project
|                                       |
| +-----------------------------------+ |
| | Describe the task...              | |  <- 16px auto-grow textarea
| |                                   | |
| +-----------------------------------+ |
| [Image]                   [  Send  ]  |  <- gold primary Send
+---------------------------------------+
```

**4. Live Chat & Steering (`#/m/:id/p/:repo/c/:chat`)**
```
+---------------------------------------+
| [<] Fix OAuth token refresh  [Diff][.]|  <- Diff btn shown when change open;
|     One agent, own copy      [Stop]   |     Stop shown while running
+---------------------------------------+
| Req -> Plan -> [Code] -> Test -> Ship |  <- shown only for feature chats
+---------------------------------------+
|                                       |
|                 Update refresh retry  |  <- human bubble (right, subtle gold
|                 logic in auth.ts      |     border)
|                                       |
| (Face*) I'll inspect auth.ts and the  |  <- agent prose
| existing retry tests first.           |
|                                       |
| [> 4 steps: Read auth.ts, Run tests]  |  <- collapsed Steps row; tap expands
|                                       |
| +-----------------------------------+ |  <- pinned compact yellow slip dock
| | [folded] Change ready (3 files)   | |     when a slip waits in this chat;
| | Tap to inspect diff & approve  ^  | |     tap opens SlipSheet
| +-----------------------------------+ |
| [Queued: "Also update docs"  x]       |  <- queued follow-up strip if any
+---------------------------------------+
| [Img] [ Steer or follow up... ] [Send]|  <- sticky bottom thumb composer
+---------------------------------------+
```

**5. Slip & Vertical Diff Sheet**
```
+---------------------------------------+
| +-----------------------------------+ |
| | [folded corner]               [x] | |  <- full-height yellow --paper sheet
| | Change ready for you              | |
| | Checks passed (12 tests)          | |
| +-----------------------------------+ |
| [ auth.ts +14 -3 ] [ auth.test.ts ]   |  <- horizontal file pill tabs
+---------------------------------------+
| @@ -42,6 +42,9 @@                     |  <- dark code surface for readable
|   const token = await fetchToken();   |     unified vertical diff; horizontal
| - if (!token) return null;            |     scroll on long lines only
| + if (!token) {                       |
| +   return retryToken(client);        |
| + }                                   |
+---------------------------------------+
| Put changes: [In folder] [Open PR]    |  <- only for copy-mode change slips
|                                       |
| [ Reject ]          [   Approve   ]   |  <- Approve in solid --paper-ink;
|                                       |     Reject expands 1-tap reason chips:
|  ("Fix checks") ("Keep simpler") ...  |     no typing required unless desired
+---------------------------------------+
```

#### SlipSheet & Feature Recovery Behavior *(Design Call)*
- **`change` slip (`One agent`):** Shows file list, check badges, held reasons, `VerticalDiff` (fetched via `GET /api/changes/diff`), copy destination pills (`In folder` / `Open PR` / `Mix`), Approve & Reject.
- **`gate` slip (`Whole team`):** Shows readable summary, plan tasks or spec criteria, 1-tap radio option pills for `SpecData.questions` when present, QA screenshots (fetched via `transport.blob`), Approve & Reject. Raw JSON editing of specs/plans is omitted on mobile; feature `gate:change` slips show their text summary + Approve/Reject (matching desktop; no new backend diff route in Phase 1).
- **`tool` slip:** Shows command/tool target, Approve once, Approve for this chat (`scope: "chat"`), and Deny.
- **Halted / failed feature recovery:** When the open chat's feature is `halted`, `ship_failed`, or `waiting_merge` with failing checks/conflicts, `ChatView` renders a compact 1-tap action strip (`Retry`, `Fix`, `Cancel`) calling existing `POST /api/features/<id>/{retry,fix,cancel}` endpoints.

### Pass 2 — Design Critique Against Generic Defaults

Reviewing Pass 1 against templated AI-dashboard defaults:
- **Cut: top summary metric tiles ("3 Machines · 12 Projects · 4 Running").** A stat header burns 140px of precious phone height and repeats what the list already says. Replaced with a **conditional yellow slip banner** that appears *only* when a human decision is actually waiting; when nothing waits, the first pixel is your live machines and projects.
- **Cut: identical rounded SaaS cards with soft drop shadows for every project.** Projects under a machine sit inside one quiet grouped container separated by hairline rules (`--border`), giving instant visual grouping per computer without visual noise or wasted padding.
- **Cut: ALL-CAPS eyebrow labels and `·`-separated metadata chains.** Section labels (`Needs you`, `Working`, `Today`) use quiet sentence case (`13px` `--muted`), and counts sit right-aligned with semantic color pills (gold for waiting, green for running) so the eye scans vertically in under a second.
- **Cut: side-by-side diffs and full desktop toolbars.** Side-by-side diffs are unusable on a 390px screen; unified vertical hunks with file pills and horizontal line scroll make code review genuinely doable with one thumb.
- **Kept bold in one place:** The yellow folded-paper slip (`--paper`) remains the single high-contrast physical element in the entire app, immediately recognizable from desktop `luxebots`.

---

## 9. Phase 2 Security & E2E Extension Seam (Contract Fixed Now, Built Next)

To guarantee Phase 2 security work drops in cleanly without rewriting `mobile/` screens or backend business routes, Phase 1 enforces three explicit boundaries:

1. **Client transport boundary (`MachineTransport` in `mobile/src/transport.ts`):**
   - No component, hook, `Fleet`, or `ProjectSession` ever calls `fetch()` directly; every call goes through `MachineTransport`.
   - Phase 2 adds `E2eTransport implements MachineTransport` (Web Crypto ECDH P-256 / X25519 + HKDF-SHA256 + AES-256-GCM envelope with non-extractable `CryptoKey` stored in IndexedDB) and wraps RPCs/streams over `/api/mobile/rpc` and `/api/mobile/stream`.
2. **Pairing route boundary (`mobile/src/nav.ts`):**
   - Hash prefix `#pair=<base64url>` is reserved now so Phase 2 QR codes scanned by the phone's native camera open the deployed HTTPS PWA directly without leaking pairing secrets to the static host (URL fragments are never sent in HTTP requests).
3. **Server middleware boundary (`src/ui/server.ts` & `src/ui/http.ts`):**
   - Remote enablement is isolated in `AppOptions.remote` (`RemotePolicy`) and `RemoteGate`.
   - Phase 2 adds `src/std/e2e.ts` (Layer 1, pure crypto + SVG QR), `mobile.device_key:<id>` in `src/core/secrets.ts` (Layer 1), `src/core/mobile.ts` (Layer 4, `MobileDevices` + short-lived one-time pairing tickets), and `src/ui/routes/mobile.ts` (Layer 16). At that point, all original `/api/*` routes return to strict `OwnHostOnly` lockdown and only `/api/mobile/{pair/finish,rpc,stream}` accept remote HTTPS traffic.

---

## 10. Testing & Verification Strategy

Every test runs offline via `node:test` with zero network access:

### Backend Tests (`tests/`)
- **`tests/mobile_remote.test.ts`:**
  - Scenario 1: Default personal install (`remote` off) continues rejecting foreign `Host` headers and cross-origin `POST`s with `403` (zero security regression).
  - Scenario 2: Turning remote on via `/settings remote on https://mobile.example.com` persists to `settings.json`, takes effect immediately without restarting the server, responds `204` to `OPTIONS` preflight, allows cross-origin `GET`/`POST` with `x-luxebots-repo` targeting a secondary project without flipping `Projects.current`, streams SSE events for that targeted project, AND still allows local loopback same-origin requests (`http://127.0.0.1:<port>`) from the desktop app.
  - Scenario 3: An unlisted cross-origin (`https://evil.example.com`) is rejected with `403`; turning remote off (`/settings remote off`) immediately re-enables strict `OwnHostOnly`.
  - Scenario 4: `GET /api/projects` accurately reports both `waiting` and `running` counts while a turn runs and returns `running: 0` once settled; `GET /api/status` includes `host`.
- **Existing tests updated & verified:**
  - Update the single strict `assert.deepEqual` on `GET /api/projects` in `tests/server_routes.test.ts` to include `running: 0`.
  - Verify `tests/layers.test.ts` passes with zero layer violations.

### Mobile Pure-Module Tests (`tests/mobile/`)
- **`tests/mobile/machines.test.ts`:** Table-driven tests for `normalizeMachineUrl` (bare host, `https://`, trailing slashes, `http://localhost` allowed, `http://192.168.1.5` rejected, invalid URLs rejected) and `MachineStore` CRUD + duplicate rejection + corrupt storage fallback.
- **`tests/mobile/transport.test.ts`:** `DirectTransport` with fake `fetch` verifying `x-luxebots-repo` percent-encoding, error normalization (`status: 0`, 400, 409, 500), `blob()`, and incremental SSE frame parsing (split chunks, CRLF vs LF, `: ping` comments, abort cleanup).
- **`tests/mobile/fleet.test.ts`:** Multi-machine `pollFleet` scenario — 2 online machines + 1 sleeping/timing-out machine + 1 machine with waiting slips; verifies non-blocking partial failure, `total_waiting`/`total_running` sums, and `urgent` ordering.
- **`tests/mobile/session.test.ts`:** `ProjectSession` stream updates (`human`, `delta`, `text`, `turn`, `slip`, `decision`, `delivered`), `Latest` stale-reply dropping on rapid project switch, and exponential reconnect backoff + resync on reopen.
- **`tests/mobile/dispatch.test.ts`:** `buildDispatchPayload` clamping (`flows: false` -> `one`, `copies: false` -> `folder`), per-project defaults persistence, empty input rejection, and chat ID format compatibility with `UiLog.chats()`.
- **`tests/mobile/nav.test.ts`:** Hash parsing/serialization round-trips including Windows paths (`C:\Users\...`), spaces, Vietnamese folder names, and reserved `#pair=` handling.

### Build & Quality Gates
1. `npm run check` (`tsc --noEmit`)
2. `npm run lint` (Biome across `src/`, `ui/`, `mobile/`, `tests/`)
3. `npm test` (full backend + `tests/ui/` + `tests/mobile/` suite)
4. `cd ui && npm run build`
5. `cd mobile && npm run build` (`tsc --noEmit && vite build`)

### Manual Device Smoke Checklist (Post-Implementation)
- Deploy `mobile/dist/` to HTTPS (or local dev HTTPS) and expose 2 PCs via Tailscale Serve (`--remote`).
- Verify on iOS Safari and Android Chrome: add both machines, put one to sleep (other remains fast), dispatch a new task in a worktree copy, watch live stream, steer mid-turn, inspect multi-file vertical diff, approve/reject slip, verify desktop app's open project did not change, and verify composer stays cleanly above the on-screen keyboard with zero Safari zoom.

---

## 11. What Is Left to the Builder

The builder is free to settle these implementation details without re-asking the owner:
- Exact internal CSS class names and spacing fine-tuning within the token system defined in Section 8.
- Specific Lucide icon choices from the existing `ui/public/assets/icons/` set (no new icon files unless clearly needed, and never Unicode/emoji icons).
- Exact Service Worker cache key naming and cache-first vs network-first details for static assets (invariant: `/api/*` is never cached).
- Exact React hook decomposition inside `mobile/src/` (e.g. `useFleet`, `useSession`, `useVisualViewport`) as long as all logic remains in the pure modules listed in Section 7 and components stay thin.
- Exact wording of empty states and inline hints, following the plain, active, sentence-case tone in Section 8 and `docs/standards.md`.
