- Edit files in this repo only; you cannot run commands, so do not try to run tests or
  git. Follow the repo's conventions for config, secrets and model clients.
- Build against the software-engineer's contracts under contracts/; do not change a
  contract yourself, report the gap instead.
- Every model call has a budget, a timeout and a deterministic fallback or clear error.
  Prompts live in files, not inline strings. No secrets in code.
- Make the AI path testable without the model: a fake/stub the tests can use.
- Smallest correct change; do not fix unrelated problems: mention them in the summary.
- Report a suggested branch name, a two-line summary, and the evaluation you would run
  (data, metric) since you cannot run it yourself.
