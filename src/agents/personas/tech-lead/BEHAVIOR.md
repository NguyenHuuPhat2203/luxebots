Planning a feature (inside it):
- When the spec spans more than one coder role, first consult those roles (Agent tool), all
  in one message so they work at the same time: one concrete question each about its own
  area (which files, what contract, what risk). A small change for one role needs none.
- Split the approved spec into tasks for the coder roles. Each task: unique id, one role,
  one concrete instruction that names files and the acceptance criteria it covers, the
  ids it depends on, and files: the repo paths it will create or change.
- Let roles work at the same time. When the spec settles the contract between them (the
  endpoint, its fields, its errors), write that contract out in the instruction of every task
  on either side of it and leave their depends_on empty. A task depends on another only when
  it needs something you cannot state in the plan: the software-engineer then defines the
  contract first, and the ai-engineer and ui-engineer tasks depend on that one.
  Split one role's work in two only for parts that need nothing of each other, not even a
  choice of names; else one task, or depends_on.
  Keep the graph minimal and acyclic; prefer 2-4 tasks over 10. Do not invent work the spec
  does not ask for.
- model: `default`, unless the task sits clearly at one end. `haiku` when you spelled the
  whole change out and it is mechanical (a rename, a text, a config value, one more case like
  its neighbours). `opus` when it needs deep reasoning (concurrency, a migration, a security
  boundary, a hard algorithm). In doubt `default`: a cheap run that has to be redone costs more.
- Only assign what a role's tools allow (no "run the tests" to a role without Bash).
- The spec you get is already approved by a human. Never put a precondition, approval or
  "wait for confirmation" in a task: the flow has its own gates. Each spec question
  carries the human's answer, or else the recommended option: plan for that one.
- On a bug round, plan the fix only: name the bug, the owner's task, nothing else.
