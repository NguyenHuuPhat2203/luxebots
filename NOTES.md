# Notes

What is left for later, and why. A note goes when its work is done.

## Routers, and back to Auto

Since 0.6.0 a message with no pick runs on the newest **Sonnet at medium effort** (`DEFAULT_MODEL`, `DEFAULT_EFFORT` in `src/core/domain.ts`; `DEFAULTS` in `ui/src/model_pick.ts`). **Auto** can still be picked: the router then chooses the model and the effort for each message. The goal is a set of routers good enough to make Auto, for both, the default again.

What there is now:

- One router (`RouterAgent` in `src/agents/lobby_agents.ts`, persona `src/agents/personas/router/`), one call of Haiku at low effort for every message. It chooses the department, the model, the effort, and whether a feature starts or a gate is answered.
- It picks from `sonnet`, `opus` and `haiku`, and from `low`, `medium` and `high`. Fable, `xhigh` and `max` are a human's pick: Fable costs twice what Opus does.
- It sees the message alone: not what the chat was about, how large the files are, or whether the last answer was sent back.

What to do:

1. **Split the decisions.** Where a message goes (department, feature, gate) is one question, what it runs on is another. With a model picked, one department, no mailbox and the feature flow off, the first has one answer: skip the call then, which saves its time and cost on every message.
2. **A router for the model and effort** that knows the kind of task (code, analysis, a question about a PDF), the turns before it and the efforts the model takes (`ModelChoice.efforts`). An analysis needs rules of its own.
3. **Measure it.** Keep what each message was given and how it ended (accepted, sent back, corrected by the self-check, its cost and time), and compare Auto with Sonnet at medium on the same tasks.
4. **Turn it on.** When Auto is no worse and costs less, make `AUTO` the default in both places above, and the tests that name the default say so.

## Small defects the tests pin

The tests assert today's answer; change both together.

- `formatDuration(NaN)` reads `NaNmNaNs` and `minutesSeconds(NaN)` reads `NaN:NaN`.
- A chat app's notice with no text is sent as an empty italic pair.
- A memory note saved with CRLF keeps the `\r` on its first line.
- `sentLines(messages, chat, 0)` returns every line (`slice(-0)`).

## Single and Squad, the research squad, Challenge this, endorsed metrics (2026-12-31)

- A chat's agent is named in the transcript by the page (`developer` of `Transcript.tsx`): the trace lines themselves, and so the terminal chat and the chat apps, still carry the role `software-engineer`.
- An adviser has no writing tool, but a shell command can still write: the shell watch puts it to the human after the fact.
- An adviser gets the developer's MCP servers: they are handed out by the run's role, which stays `software-engineer`.
- `/btw` uses the software engineer's model setting in every chat.
- A shell write of the research reviewer or of a coder is not fenced: only `Edit` and `Write` are.
- A research feature's commands are never put to a human, whatever `/settings approval` says; the owner's call whether research should ask.
- What a research script writes ships with the branch, but the change slip lists only `Edit`/`Write` and a Reject puts back only those.
- A run silent for 20 minutes is stopped, which a long experiment in one command could hit.
- `/feature` in the terminal and the repo bot always start a software feature.
- Team views name the research reviewer "QA": the role is unchanged.
- A research objection of priority 0 or 1 reads "Blocks the claim." even when its confidence is too low to block, so the done gate's notes can list one.
- "Explain" from the sketch is not under an answer: no button was there before, only Challenge this was added.
- Only `Write` and `Edit` are fenced to `review/` in a challenge: what a shell command changes lands in the chat's change.
- What the method reviewer writes joins the chat's change, so a waiting change slip is put again with it.
- A report version counts as challenged when its run starts: a failed or stopped run is not repeated on its own.
- Two chats in one folder: a report one writes during the other's turn is challenged in the other.
- The harness does not check that the analyst ran a metric's script in this turn; it trusts the passed line.
- A metric lapses by the bytes of its script only, not of what it imports; a line-ending change counts.
- The Metrics card is read again at a slip's answer and a turn's end, not while a script is edited mid-turn.
- Not seen in a browser: Single and Squad's new pictures, the challenge card, the Metrics card and the number's popover; the 400px at which the Git tabs drop their words is computed, not measured.
