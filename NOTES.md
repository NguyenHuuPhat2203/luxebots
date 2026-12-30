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
