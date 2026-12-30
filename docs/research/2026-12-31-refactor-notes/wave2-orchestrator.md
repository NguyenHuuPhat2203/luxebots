## Done

- `Links` members (codemod skipped): `web` -> `decidedOnWeb`, `features` -> `featuresOf`, `chat` -> `chatOf`, `editor` -> `editorOf`; `touch(chat, id, { editor })`.
- `FeatureChats.forget(featureId)` (F43): called when `startAnew` wipes a feature; a restarted one is linked to the same chat again.
- `EventStore.version(id): { count, lastId }` replaces `mark`; `spans()` returns `FeatureSpan { firstAt, lastAt }`.
- `RunAgent({ role, instruction, taskId?, undoFirst? })`, `AskHuman({ gate, text, taskId?, editable? })` (F12).
- `Feature.stopped`: `running | halted { state, late } | unreplayable`; the reason stays in `stopReason` (F14). Event payload keys and kinds are unchanged.
- `waitingGates`/`waitingGate` return `WaitingGate { gate, taskId }`; `DecideOptions.at` takes the same.
- `featureTitle`, `oneLine`, `undoneText` live in `slips.ts` (F21); `state.ts` imports `prLabel`/`prRef` from `git_contract.ts` (F8).
- `cutOff` is built on `restartedRun` (F15).
- `FakeHumans.asked`/`notices` hold `AskedGate`/`Notice`.
- `recordPath(featureId)` and `repoMapNote(files)` replace the `.replace` templates (F53).
- `decide()` returns `GateAnswer | null`; the sentence is `gateAnswerText` in `chat/gate_answers.ts`, used there and by `server/slips.ts` (F22).
- `remote` getter and private field are one public read-only `companyServer`.
- Constructor, `AgentRunnerDependencies` and `FinishDependencies` take `repo: string | null`; `mainRepo()` is gone; `workplace(feature)` and `AgentRunnerDependencies.place(featureId, signal)` lost the role (F17).
- A chat without features gets none from `chatFeatures`, with no scan (F25, new test).
- `markMerged(number, { mergedBy, mergeCommit, mergedAt })`; `slack.deliver({ send, url, text, onFailure })`, `slack.connect({ send, url, hello })`.
- Telegram `call(method, params, { timeoutS })`, `download(id, { limit })` (R27); Discord `call(method, path, { body, signal })`; Slack `call(method, params, { signal })`; both `download(url, { signal, limit })`.
- `HostDownError.name` is `"HostDownError"` (nothing compared the old string).
- `git_host.ts` re-exports removed; importers use `git_contract.ts`, `fake_git_host.ts`, `github_host.ts`, `gitlab_host.ts`.

## Not done

- F16 (composing the orchestrator in `server/project.ts`): not in this wave; only the `repo` argument changed there.
- `onError` for `Gateway`/`Socket`: both already take it; passing it is the server area's.
- Session snapshot (`sessionSnapshot()`): done by the brains area.
- R3 (`before` to `runChecks`) and R12 (`leftBranch` in `Shipping.drop`): done by the repo area.
- `BrainRequest.liveText` in `runner.ts`: belongs to the owner of `core/domain.ts`.
- Feature cache without the `version` comparison (rest of F7): optional; tests append to the store behind the Orchestrator.
- `Post` (`postNote`) keeps `(url, text)`: two values, injected by routines and the inbox.
- `slips.prBody` still spells the record path: using `recordPath` would make `slips` and `record` import each other.

## For the architecture docs

- A chat is offered (gate answers, `/approve`, `/retry`, the router) only the features linked to it; another chat's feature is reached by naming its id or through its card. Before, a chat with none was offered all of them.
- A project's orchestrator works on one repo (`repo: string | null`).
- `Orchestrator.decide` returns what was answered; the chat side words it.
- `FeatureChats` (`orchestrator/store.ts`) says which chat a feature answers to and forgets a wiped one.
- The wording of a feature (`featureTitle`, `oneLine`, `undoneText`) is in `orchestrator/slips.ts`; `state.ts` imports no HTTP client.

## New modules

None.

## Checks
- `npx tsc --noEmit -p .` and `cd ui && npx tsc --noEmit`: clean.
- `npx biome check --write` then `npx biome lint` on every touched `.ts`: nothing reported.
- `node tests/support/standards.ts` on the same files: 0 comments, 0 short names.
- `node --test --test-timeout=300000 --import ./tests/support/setup.ts <file>`, one after another, on 53 files (every touched test file, those covering the change, `layers`): all pass; `chat_ui`, `lobby`, `orchestrator_lobby`, `slips` and `connections` after their fixtures were moved to the new shapes, rerun.

## For the integrator

- `repo` (W2Repo) edits `ship.ts` `drop`, `runner.ts` `ChecksRun`/`refusal`, and the `checks.load` calls; `brains` (W2Brains) edits `session()`/`sessionSnapshot()` and `FEATURE_ID_BYTES` in `orchestrator.ts`. Expect adjacent-line conflicts around `declaredFlows()` and the `AgentRunnerDependencies` literal: keep both sides.
