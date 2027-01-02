# Single and Squad

## What it does

A new task has two choices, Single and Squad. Single is one agent: clicking it (or its face above the greeting) picks one of eight. Software engineer, AI engineer and UI engineer change code in the task's own copy. The data analyst is the former Analysis. QA, DevOps, Tech lead and Business analyst read and advise in your folder: they run commands (asked about like any command) and search the web, and get no tool that writes. Squad picks Software (the feature flow) or Research. A chat keeps its agent for good.

## How it works

- `SINGLE_AGENT_TRAITS` (`src/agents/lobby_agents.ts`): `Record<SingleAgent, …>` of persona, specialty role, writes, crew, own copy. `DeveloperAgent` takes `agent`. A writer's prompt is the developer persona plus the role's `SOUL.md`; an adviser's is the role's `SOUL.md` plus `personas/adviser/BEHAVIOR.md`.
- `AgentPicks` (`src/chat/agent_picks.ts`) keeps the chat's agent; the analyst stays in `Analyses`, the software engineer is stored nowhere. First pick wins. Copied to a fork, dropped with the chat.
- `POST /api/lobby` takes `agent` only with `mode: "one"`; `place: "copy"` is ignored for an agent without its own copy.
- A chat with a picked agent is routed like an analysis: never to a department, never starting a feature.
- Session: every single agent speaks in the chat's `software-engineer` session. A chat has one agent for good, so it resumes its own conversation, and rewinds, forks, `/btw`, `/new` and the fleet need no second key. Trace lines also stay `software-engineer`.
- Model and effort: the per-role override of `/settings` follows the agent's role (a QA chat takes `quality-assurance`'s); the analyst and software engineer use `software-engineer`'s, as before.
- Page: `ui/src/agent_pick.ts` (cards, stored pick, body, texts), `ui/src/components/WhoPicker.tsx`. `localStorage`: `mode` (`one`/`team`; an old `analysis` reads as the data analyst), `agent`, `squad`.

## New modules and their layer

- `chat/agent_picks`: the layer of `chat/analyses`.
- `ui/src/agent_pick.ts`, `ui/src/components/WhoPicker.tsx`; persona folder `src/agents/personas/adviser/`; `ui/public/assets/faces/analyst.svg`.

## Stored data

- `<project>/agent_picks.json`: `{ "<chat>": "<SingleAgent>" }`. Missing file: every chat is the software engineer or, per `analyses.json`, the analyst.
- `ChatListing.agent?` on the wire.

## Not done or left open

- The transcript's speaker face and "Software engineer is working" still show the developer for another agent's chat (traces carry that role). The sidebar row and the chat head name the agent.
- An adviser has no writing tool, but a shell command can still write; such a change is caught by the shell watch and put to the human like any change.
- The owner's MCP servers are handed out by the run's role, which stays `software-engineer`, so an adviser gets the developer's servers.
- `/btw` uses the software engineer's model setting in every chat.

## BUG?

- Nothing seen.
