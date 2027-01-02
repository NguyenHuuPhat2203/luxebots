# tests-only-2

## Done
All ten files: comments removed, short names replaced, parameter and return types declared, scenario blocks that had a title comment are now named functions, other comment knowledge is in assertion messages. Assertion count per file is unchanged; no test removed. The audit (`tests-shell.md`) has no finding or performance candidate for these files.

- `tests/settings_api.test.ts`: `any` bodies replaced by the types of `core/wire.ts` (`bodyOf`, `get<Body>`, `run<Status>`), which also removed the `biome-ignore`.
- `tests/export.test.ts`: `Served` type, names.
- `tests/ui/change_view.test.ts`: `loader` helper is `handAnsweredLoader` with a `HandAnsweredLoader` type.
- `tests/ui/blocks.test.ts`: nested ternary is `kindOf`.
- `tests/ui/{jobs,dock,chat_list,composer,markdown,task_block}.test.ts`: names and types.

## For the architecture docs
- `core/settings` / `server/routes/settings`: the `reader` flag of a role in `GET /api/settings` means "may use OpenAI or Google" (the `/settings` rule), not "is on one now".
- `ui/src/markdown.ts`: a link's userinfo is never taken for its host, and a host's trailing dot is ignored.
- `ui/src/blocks.ts`: an empty meter bar would read as 0 %, so an unknown total draws none.
- Suspected defects the tests pin (their old `BUG?` comments): `formatDuration(NaN)` reads `NaNmNaNs`; `clock(NaN)` reads `NaN:NaN`; `sentLines(messages, chat, 0)` returns every line (`slice(-0)`).

## Proposed for shared names
| file | old | new | kind | why |
|---|---|---|---|---|
| ui/src/markdown.ts | `t`, `v`, `c` of `MarkdownBlock`/`Inline` | `type`, `value`, `children` | field | one-letter names |
| ui/src/blocks.ts | `k`, `t` of a diff line | `kind`, `text` | field | one-letter names |
| ui/src/blocks.ts | `req`, `tok`, `ms` of `TaskRow` | `requests`, `tokens`, `durationMs` | field | abbreviations |

## Needed elsewhere
| file | what | why |
|---|---|---|
| (none) | | |

## New modules
None.

## Not done
Nothing left in the slice.

## Checks
From the checkout root, F = the ten files:
- `npx tsc --noEmit -p .`: no error.
- `npx biome check --write $F`, `npx biome lint $F`: nothing.
- `node tests/support/standards.ts $F`: `0 comments, 0 short names`.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts <file>` per file: all pass (50 tests).
