# 3D office

The 3D office scene, the director (SSE → cue), the state of each role, how the shapes are built.
Back to [core.md](core.md).

## 3D office

(`web/src/office/`, the Office pane: a tab of the tools beside the chat, or wherever the user drags it (see "Layout" in [web-ui.md](web-ui.md)). `three` is lazy-loaded as its own chunk of ~150 KB gzip when the Office tab is first selected; a pane that is not shown is not built: switching the tab away makes `Stage.dispose()` release the scene, and switching back builds it again, with the figures seated at their desks as on page load. The `Ctrl+\` key opens or closes the pane.)

History: 3D with Kenney GLB (2026-11-10) → 2D canvas (2026-11-16) → procedural 3D (2026-11-17). This version has no asset file: everything is put together from rounded shapes in code.

- `colors.ts`: who wears which colour, pure (no three, so node can check it): `ROLE_COLOR`, `colorFor` (custom agent), `hash`, and `Look`, `LOOK`, `lookFor` (the face of each role: skin, hair, glasses, headset, hat, robot) which `chibi.ts` draws in 3D and `Avatar.tsx` draws as the web's SVG. The chibi's labels use Inter.
- `world.ts`: the floor plan (data) + building the scene.
  - `Kit`: the shared set of shapes (a box with rounded edges `RoundedBoxGeometry`, sphere, spherical cap, cylinder, capsule, ring), flat colour `MeshLambertMaterial`; geometry and material are cached by key, released once. Small shapes use fewer faces.
  - Outside the house = a city seen from a rooftop, built in `city.ts` (`buildCity(scene, kit, owned, doorZ)` returns `{ dusk(on), drift(t) }`; `world.ts` only calls it). No more lawn, trees or garden:
    - the rooftop: a concrete floor with joints, a low wall with a glass railing, a wooden boardwalk from the house door to the **elevator hut** (with a door and a light panel; a subagent steps out of this door, `world.door`, x=14), 3 air conditioners, a water tower, an antenna mast, 4 solar panels, a bench, 3 potted plants, string lights on 3 posts (along the left edge and the back edge, behind the office wall so they do not hide the desks);
    - around the rooftop: about 125 pastel box houses, two window styles, a shared canvas texture; the ring of nearest houses is lower than our rooftop (top below -12) so that the default camera looks over the roofs; tall towers stand only at the two sides, forming the skyline when the camera turns; the houses behind are lowered so that they do not block the view to the bridge;
    - the ground is very far below (`GROUND` = -120): a street grid of 24 units, thousands of street lights at dusk, cars running on the streets;
    - the bay (1400 × 300) has a **suspension bridge** at z=-250 (towers, cables, hangers, lights along the deck, cars) and a far shore with a strip of houses in two rows; fog (150 to 560) blends colour into the horizon;
    - the sky dome is drawn behind everything (`depthWrite: false`, `renderOrder = -1`), so houses beyond the dome's radius are still not cut;
    - dusk (`dusk(true)`, dark theme): the windows glow (warm and cool, about one fifth of the floors fully lit), street lights, bridge lights, string lights, stars and the moon, a soft reflection streak on the water under the bridge lights and the far shore; the clouds hide. By day: a blue sky, white clouds, pastel houses, windows not lit;
    - the default camera looks down about 35 degrees, the top edge of the frame reaches at most 20 degrees below the horizon, so the sky, stars, moon and the horizon are seen only when the camera is turned; in the default frame you see the near roofs, the bridge far away and the far shore;
    - `drift(t)`: clouds drift, cars run (streets and bridge), warning lights blink (the antenna mast, the water tower, the 6 tallest houses, the bridge towers); nothing new is allocated each frame. `Stage` does not call `drift` when `still` (reduced motion), so all three stand still;
    - no house casts or receives a shadow; the lighting is still one shadow-casting `DirectionalLight`.
  - The house: a base + a plank floor (one texture drawn with canvas), cream walls with a mint-green baseboard, the back wall has 3 windows, a job board, a clock, a bookshelf; the right wall has an open door; the rest corner has a sofa on the left; a rug + a round meeting table + 3 chairs; a potted plant, a floor lamp, a trash bin.
  - Each role's desk: a white top, a stripe in the role's colour, a laptop (the lid glows blue while typing), books, a cup, a chair in the role's colour.
  - Lighting: `HemisphereLight` + one `DirectionalLight` casting a soft shadow; the dark theme is evening (deep blue sky, the room's lights `glow` on).
- `chibi.ts`: a 3D figure put together from `Kit` (a big round head, a capsule body in the role's colour, capsule arms and legs, blinking eyes, pink cheeks), one face per role (tech-lead wears glasses, ai-engineer is a robot, devops wears a hard hat, software-engineer wears a headset…; a custom agent takes it from the hash of its name). The poses idle/walk/sit/read/write/type/hold/pick/nod/shrug are a row of joint-angle numbers (`aim`), and the joints slide toward it; `overlay` draws the name tag, the job line, the sign cell, the speech bubble.
- `director.ts` is pure: SSE message → cue:
  - Read/Glob/Grep → `fetch` goes to the shelf to get a book and read it;
  - Edit/Write/diff → `write`;
  - Bash/Agent/mcp → `type` the laptop lights up;
  - Agent → the subagent steps out of the elevator hut's door at the end of the boardwalk (`world.door`), stands in front of its role's desk, a terminal `task` → walks out;
  - `ask` → takes a paper to the meeting table;
  - `state` after review → `release` nod/shrug back to the desk.
  - a stored thought (`text` with `input.thinking`) never becomes a figure's speech.
- `stage.ts`: `WebGLRenderer` + `OrbitControls` (rotate, zoom), and a 2D canvas laid over the top for the labels (sharp text, not through a texture). A behaviour queue per figure (merging the same kind, at most 6); the path takes the freer of the two aisles (`AISLE` at the front, `BACK` along the back wall) and the free column to the right of each desk. `resize` pulls the camera back to fit the room, keeping the viewing angle. `world` and `figures` are private: outside `Stage` there are only `dispatch`, `resize`, `setQuotaHit`, `setDusk(on)` and `dispose`. The laptop lid glow and the book on the desk are changed by `world.deskBusy(role, {laptop, book})`, not by `Stage` touching the materials. The dark theme comes in through `setDusk`: `Office.tsx` reads the page's `data-theme` when it opens and each time it changes (`MutationObserver`), with no loop asking on every frame. `Chibi` takes `still` (reduced motion) and `seated` as constructor parameters; `walk(path)` has no callback.

The office receives the **raw SSE** (`App.subscribe`), not the merged transcript (a tool_use replaces the live line in place, so it does not appear through `msgs`).

Check: `tests/web/director.test.ts` (`node:test`, runs in `npm test`; `director.ts` uses `TERMINAL`, `subagentDone`, `agentName`, `web/src/feed.ts` and `fmtDur` of `web/src/blocks.ts`, so the rule "the subagent is done" and the way a duration is written have only one copy). `npm run build` in `web/` checks the types of the rest.

Run for real 2026-11-17 (browser, cues simulated through `Director`): the lead goes to the shelf for a book → goes back to read; SE/QA type with the laptop lit; a subagent enters the door, lines up in front of the desk, `+N` past 4; BA and tech-lead take a paper to the meeting table, each to a seat of their own; dark theme; quota red; reduced motion jumps straight to the spot. The city scene (2026-11-23) was viewed in a browser through a page that builds only `Stage`, by day and at dusk, the default angle and a wide turned angle; about 338 thousand triangles per frame (the whole shadow pass included; the old garden version about 390 thousand).

## Who is working / who waits on me / what is stuck / what it costs

(2026-11-11, see `docs/research/2026-11-11-office-references.md`):
`Director` (still pure, time comes in only through `now`) emits the extra cues `status`, `label`, `idle`, only when they change.

The **sign cell** beside the head (`badge.ts`, Lucide icons `hand`/`x`/`ellipsis`/`check` drawn onto the canvas, the colour read from a CSS var when set), by priority:

1. waiting for a human (`--accent-ink`, the figure holds the gate slip, until `decision`/`halted`/`declined`/`reset`)
2. error (`--danger`: `tool_result.input.is_error` until the next `tool_use`/`diff`, `result.input.is_error` until the next trace, subagent `task` failed/killed)
3. thinking (`--muted`: there is a `delta`, no tool is running)
4. done (`--success`, a top-level `result` without error, fades after 4 s).

While working there is no sign (the posture already says it).

The **labels** (name tag, job line, bubble) are drawn on the outer 2D canvas: `Stage.drawLabels` projects each figure's head top onto the screen. Labels do not overlap: a label that touches an already placed label is pushed up (the roles have their desks placed first, so their labels stay still).

The **job line** on the name tag:

- a running tool `Edit app.ts · 12s` (basename/command cut short, counted from `tool_use` to `tool_result`),
- a finished turn `$0.04 · 31s` (`cost_usd`, `duration_ms`) and then fades;
- a subagent shows the `task` text;
- when a chat's turn ends (the `turn` message `running: false`: done, stopped by Stop, or failed), the in-flight tool, the label's clock and the "thinking" state of every role that has a trace in that chat are ended as a `result` would do (a cancelled turn sends no `tool_result`), and that chat's subagents walk out. The tools and thinking of other chats are left as they are. `useFeed` passes the `turn` message to `subscribe`, and `Office` feeds it into `Director`.

**Idle = standing**:

- `Director.tick` every second (from `Office.tsx`), a role with no trace for 20 s (`IDLE_MS`), no tool in flight (for example waiting for Keep/Undo), not at a gate → stands beside its desk;
- a new trace → sits back down before the job cue;
- `seat()` computes every role that has a desk from the page opening, so when the office is quiet the whole team stands (always sitting means busy or waiting).
- A delta emits no cue (only a change of state does).

**Subagents** of the same role line up side by side in front of that role's desk, facing out to the room (4 places, past that a `+N` badge; a free place does not shift up, ponytail); the whole row shares one name tag; at most 3 speech bubbles, a new bubble pushes out the oldest. A subagent grows from small at the elevator hut's door when it arrives and shrinks when it leaves. A subagent leaves with an error sign (and its caller also has an error sign) when its `subagentState` is `failed`: the `task` line ends with `failed`, `killed` or `stopped`, read the same way as the web's card and DAG (`feed.ts`).

**Reduced motion**: still one render loop, the `still` flag on `Stage`/`Chibi`:

- walking becomes a jump to the spot, clouds, cars and warning lights stand still (`drift` is not called), the camera does not glide by inertia,
- poses are static frames, no eye blinking,
- the sign disappears instead of fading,
- quota out: the red light stays lit (normally it blinks).

**Tab** `(N) luxebots` when N features have `waiting` (`App.tsx`).

## Guests and gates

A custom agent gets a guest desk (`GUEST_AT`, 4 places, given in order of appearance), a colour hashed from its name (`colorFor` in `colors.ts`, skipping the yellow range, hue 35 to 55, which is the colour of the human side, the purple range, the red range and the green range so that a name does not look like a status sign). The role colours (`ROLE_COLOR`, the same hue as the `.r-*` of `app.css`): ai-engineer is lime green `#84cc16`, not yellow; tech-lead still has yellow, waiting for the repo's owner to decide.
The router has no figure.

VS Code's tools also have cues (2026-11-11, `director.ts`):

- `read_file`, `grep_search`, `file_search`… → go get a book;
- `replace_string_in_file`, `create_file`, `apply_patch`, `vscode_edit`… → write.

Gates (2026-11-11):

- `ask` → the figure takes a paper to the meeting table, each to a seat of their own (`world.meeting`, no standing on top of each other). A gate slip goes to the role's desk by `GATE_ROLE`; a chat's `change` and `tool` slips (2026-11-23) go to the `software-engineer` desk, because that is the chat's developer (`kind` decides, not `gate`);
- when a slip is decided (a `decision` matching `slipId` = channel + `key`, from anywhere; a `decision` for a slip that is not open closes nothing) the figure goes back to the desk, and `approved` chooses a nod or a shrug. A slip put up again with the same `key` (a chat's change after a turn) is still one paper;
- `state=halted`, `declined` or `reset` closes every slip of that channel.
- A role that still has other slips waiting (2 features, 2 change tasks, 2 tool commands) stays at the meeting table until the last slip; held for more than 10 minutes, it goes back to the desk by itself.
- After a page reload `open` is empty: the director listens only to live messages, so a slip that was waiting then has no one holding a paper (like the gate before); the real slip is still in the `.slip-dock` and the bell, taken from `GET /api/slips`.
