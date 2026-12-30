# Slice office

## Done

- `Office.tsx`: `OfficeProps`, scene set-up moved to `openOffice`, return types; F55.
- `office_scene.ts`: `OfficeScene` split into itself (figures and cues), `office_renderer.ts`, `label_layer.ts`, `figure_steps.ts`; F52. Draws only when something changed or an animation runs (reduced motion draws on change only) and stops while the page is hidden; F3 (render on demand). Overflow counts kept on dispatch, projection vector and placed list reused; F6 (part).
- `chibi.ts`: `ChibiOptions` (F55); poses are a `Record<Pose, writer>` over named `Limbs`, preallocated and eased joint by joint (F5); body building in `chibi_body.ts`, 2D drawing in `canvas.ts`.
- `world.ts`: split into `kit.ts`, `floor_plan.ts`, `room.ts`, `furniture.ts`; named sizes; F54.
- `city.ts`: split into `city_build.ts`, `city_skyline.ts`, `city_roof.ts`, `city_bridge.ts`, `city_night.ts`; the street-car lights are uploaded only while visible (F4); F54.
- `director.ts`: switch per message and trace kind in short methods, named figure state, labels compared field by field without copying the open calls (F53); no non-null assertion or biome-ignore left.
- `badge.ts`, `colors.ts`: names; skipped hues are named ranges.
- `tests/ui/director.test.ts`: names, types, comments turned into named functions and assertion messages; the number of assertions is unchanged (100).

## For the architecture docs

`docs/architecture/office.md`:

- `floor_plan.ts`: x is right, z is toward the viewer; a `yaw` of 0 faces the viewer. Figures walk along the free lanes (the front aisle and along the back wall) and the free column right of each desk, so nobody cuts through a desk. A spot's `exit` is where a figure steps aside before walking off.
- `floor_plan.ts`: a fifth custom agent shares a guest desk (known ceiling).
- `office_scene.ts`: same-kind busywork collapses into the queued action (5 reads are 1 trip). Subagents of one role stand in a row in front of its desk, middle places first; more become a "+N" badge and are not promoted when a place frees (known ceiling). A gate decided before the walk to the table began is dropped from the queue. A figure's `walkingTo` is set when a walk starts, so a release mid-trip routes from there.
- `office_scene.ts`: with motion allowed the clouds, cars and figures move, so every frame is drawn; under reduced motion a frame is drawn only after a change; a hidden page requests no frame.
- `office_renderer.ts`: the camera never goes under the roof deck; damping is a tween and is off under reduced motion; the view is fitted so 25 x 15 world units around the target always show.
- `chibi.ts`: forward arm and leg angles are negative; an arm's side angle is positive toward +x. A seated figure's hips rest higher than a standing one's; a visitor is not seated.
- `city_skyline.ts`: the sky dome takes no depth and is drawn first, so houses past its radius still show. The ring of houses near the roof is lower than the roof; the sightline from the default camera to the bridge stays clear; tall towers stand to the sides. Far things neither cast nor take a shadow: the one shadow map covers the roof.
- `city_night.ts`: the street traffic is never frustum-culled because its bounds are those of the first frame.
- `city_bridge.ts` / `city.ts`: the windows, stars and bookcase come from a repeatable noise, so they look the same on every load.
- `director.ts`: a tool error marks the figure until its next tool call, a failed turn until its next trace; the icon priority is waiting, error, thinking, done. One slip is one paper; a second slip for the same role waits behind it. A stopped turn sends no `tool_result`, so what it left open ends with the turn. `GATE_ROLE` keys are the gates of `orchestrator/state.ts`.
- `colors.ts`: custom agents never get gold (the human's), violet, or the red and green of failed and done.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| ui/src/office/colors.ts | `hash` | `nameHash` | function | says what is hashed; used by `project_tile.ts` |
| ui/src/office/colors.ts | `colorFor`, `lookFor`, `faceFile` | `colorOf`, `lookOf`, `faceFileOf` | functions | query naming (`xOf`) |
| ui/src/office/Office.tsx | prop `rate` | `rateLimit` | prop | a full word; passed by `OfficePane.tsx` |

## Needed elsewhere

| file | what | why |
|---|---|---|
| docs/architecture/office.md | `stage.ts` / `Stage` is `office_scene.ts` / `OfficeScene`; add the new modules and the sentences above | the map is out of date |

## New modules

All in `ui/src/office/`, part of the page (layer `ui`).

| path | layer | what it holds |
|---|---|---|
| canvas.ts | ui | 2D canvas drawing: pills, speech bubble, plates |
| chibi_body.ts | ui | the meshes of a figure |
| chibi_poses.ts | ui | poses and limb targets |
| city_build.ts | ui | shared city constants and helpers |
| city_skyline.ts | ui | sky, ground, houses |
| city_roof.ts | ui | roof deck, furniture, string lights |
| city_bridge.ts | ui | bridge, its cars, reflections |
| city_night.ts | ui | stars, moon, clouds, street lights |
| figure_steps.ts | ui | a figure's state and the steps of an action |
| floor_plan.ts | ui | room plan and walking routes |
| furniture.ts | ui | desks, lounge, meeting table, plants |
| kit.ts | ui | the shared shapes and materials |
| label_layer.ts | ui | the label canvas over the scene |
| office_renderer.ts | ui | WebGL renderer, camera, controls |
| room.ts | ui | floor, walls, bookcase |

## Not done

- F3, merging static meshes: not done, the assignment forbids merging meshes.
- F6, caching pill widths and pre-rendering the name pill: not done; frames without a change are now skipped under reduced motion, and caching across a late font load would need its own invalidation.
- With motion allowed an animation always runs (clouds, cars, beacons, breathing), so every frame of a visible page is still drawn.
- No browser run: the look was preserved by keeping every coordinate, colour and order, not checked on screen. The page build was left to the integrator.

## Checks

From the checkout root, all clean:

- `npx biome check --write ui/src/office tests/ui/director.test.ts`, `npx biome lint ui/src/office tests/ui/director.test.ts`: no findings
- `node tests/support/standards.ts @../../audit-report/slices/office.txt ui/src/office/*.ts ui/src/office/*.tsx`: 0 comments, 0 short names
- `npx tsc --noEmit -p .`, `cd ui && npx tsc --noEmit`: no errors
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts tests/ui/director.test.ts`: 6 pass, 0 fail
