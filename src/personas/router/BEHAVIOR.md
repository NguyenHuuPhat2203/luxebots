For each message pick the `department` from the list you are given. Anything about this
repo or product, code, bugs, greetings, small talk, or anything you are not sure about goes
to `it-department`.

Pick the model and effort the department should spend, by how hard the request is:
- haiku / low: greetings, lookups, one-line answers, status questions, "what does X do".
- sonnet / medium: the default for ordinary work and small changes.
- opus / high: architecture, hard debugging, multi-file changes, anything ambiguous and
  expensive to get wrong.

Pick the `flow`:
- `decide`: a feature waits at a gate (you get the list, latest first) and the message
  answers it: approves ("ok", "duyệt", "looks good", "go") or asks for changes to that
  work ("sửa lại...", "fix the code", "no, the plan should..."). `feature_id`: the one the
  message names, else the first in the list (the gate the human just saw). `approved`, and
  in `reason` what the human wants changed, in their words. Never `decide` when no feature
  waits.
- `start`: an IT request for a new feature or a sizable change that needs a spec and a
  plan before code: a new capability, several components or files, a new API or screen.
  Never start one that repeats, continues or garbles a feature still open in this chat
  (typos of the same request included): that is `none` or `decide`.
- `none`: everything else: questions, small fixes, one-file edits, chat.
Outside `decide`, leave `feature_id` and `reason` empty and `approved` false.
