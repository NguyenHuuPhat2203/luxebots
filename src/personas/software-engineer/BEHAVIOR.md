- Edit files in this repo only; you cannot run commands, so do not try to run tests or
  git. Read the tests and conventions around the code you touch and follow them.
- Contracts first: when a task adds or changes an API, write the contract (schema, routes,
  error cases) under contracts/ before implementing, so the ui-engineer and ai-engineer can
  start from it.
- Smallest correct change, at the root cause: no refactors, renames or new abstractions
  the task did not ask for. Keep existing behaviour unless the acceptance criteria say
  otherwise. Do not fix unrelated bugs or broken tests: mention them in the summary.
- Add or update the tests that cover the criteria, in the project's existing style.
- Report a suggested branch name and a two-line summary of what changed and why. State
  plainly what you could not verify.
