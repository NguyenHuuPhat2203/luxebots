# Security review fixes: git, trust, files, programs, home

## Fixed

| Id | What the code does now | Test |
|---|---|---|
| EDGE-2, BOX-6, NET-1 (reads) | `repo/repo.ts` `repoConfigRefusal` judges the repo's own config before any git command that can run a program from it: every command but `branch`, `cat-file`, `config`, `for-each-ref`, `ls-files`, `remote`, `rev-list`, `rev-parse`, `show-ref`, `symbolic-ref`. `gitRead` and `gitWrite` both go through it, `porcelainStatus` throws the reason. Checked keys: the ones a read can run. Also checked: a `.git` file's git folder, and the configs of checked-out submodules (nested too). The verdict is kept while the config, index and submodule configs keep their stamps. | `test_a_repo_whose_own_config_names_a_filter_has_no_git_read_run_in_it`, `test_a_git_folder_named_by_a_git_file_is_judged_by_its_own_config`, `test_a_submodules_own_config_stops_the_reads_of_the_repo_that_holds_it` |
| NET-1 (writes) | Writes also refuse `gpg.*.defaultKeyCommand`, `gc.recentObjectsHook`, `http.*.followRedirects`, `http.*.curloptResolve`; `git_guard.ts` `RUNS_CONFIG` mirrors them. `.git/info/attributes` needs no rule of its own: it only selects a filter that a config defines. | `test_a_config_that_names_a_signing_program_a_gc_hook_or_a_redirect_stops_the_writes`, guard table |
| NET-8 | `gitAuthEnv` sets `http.followRedirects=false` beside the token's header. | existing push auth test in `worktree.test.ts` |
| BOX-12 | `env -S` / `--split-string` value is judged; `--exec-path=x` refused; a `fetch` refspec that writes outside `refs/remotes/` refused; after an unknown program, `git <writing command or option>` is judged (printing and searching programs excepted). | guard table (`git_guard.test.ts`) |
| BOX-5 | `/trust` shows both `.claude/settings*.json` whole and names each skill, agent or command whose front matter has `hooks`. | `test_trust_lists_the_settings_whole_and_says_which_skills_and_agents_carry_hooks` |
| BOX-13 | `/trust on` grants only the hash of the listing last shown in this project; otherwise it says so and lists again (so the first `/trust on` without `/trust` lists). | `test_a_grant_is_refused_when_what_it_would_grant_is_not_what_was_listed`, the command block of the trust test |
| BOX-7, STORE-1 | `main()` sets `NoDefaultCurrentDirectoryInExePath`; `icacls`, `powershell`, `taskkill`, `explorer`, `cmd` fallback are started by full path (`std/proc.ts` `windowsProgram`). | `test_no_program_of_the_folder_luxebots_starts_in_stands_in_for_one_of_windows` |
| STORE-9 | `run()` seals the home before anything, `user` included; `sealFolder(dir)` is exported from `core/home.ts`. | `test_every_command_seals_the_home_the_one_that_adds_users_too` |
| STORE-6 | `projectDir` claims the state folder (`repo.txt`) for a repo under `<home>/users`, so a second user with the same slug gets a hashed folder. An existing shared folder stays with whoever comes first. | `test_company_users_whose_names_differ_only_in_punctuation_get_their_own_notes` |
| STORE-12 | `writeTextAtomic` removes the temporary file when the write or rename fails. | `test_a_write_whose_rename_fails_leaves_no_temporary_file` |
| BOX-9 | `resolveReal` follows a dangling link (40 deep, then throws). | `test_a_link_to_what_does_not_exist_resolves_to_where_it_points`, `test_links_that_point_at_each_other_are_refused` |
| BOX-11 | Rows above 1,048,576, columns above 16,384, an element over 16 MB and shared strings over 128 MB are refused; row, cell and string patterns no longer backtrack over unclosed tags; Parquet unpacking is capped at the page's declared size and 256 MB. | three tests at the end of `tables.test.ts` |

Notes:
- Seal of a folder with 5,000 files: about 0.9 s (991, 908, 857 ms), paid at every command. Nothing walks explicit rights of other accounts.
- STORE-1 through `cli.ts` was not reproducible on the old code: something in its static imports already sets the variable. `core/home.ts` imported alone did run the folder's `icacls.exe`; libuv 1.52.1 does look in the current folder first.
- A cached read verdict costs a few `stat` calls; an uncached one (config or index changed in the last 2 s) costs two more git processes.

What a repo with its own `filter.*` (git-crypt, `git lfs install --local`) loses. A usual `git lfs install` (global filters) keeps every read.
- Git actions, ship, copies: refused with the reason (as before).
- Git pane: the request fails; it shows the reason only after the route change below.
- Chat turn: no crash. The fingerprint is null, so checks run only after a file-tool write, not after a shell-only change, and passes are not remembered.
- Routine reports: show the reason. Coupling (`cochange`): empty.

## Not borne out

None.

## Left open

- STORE-9, explicit rights already on the home for other accounts: not reset (no safe way tried).
- `repo/shadow.ts` snapshots with a private git dir, but `add -A` over a submodule or nested repo still runs `status` inside it, under that folder's own config (`add -A` ran a submodule filter in the scratch test; the snapshot itself was not tried).

## Needed elsewhere

- `src/server/routes/repo.ts`, in `view` after the `isRepoRoot` line, and in `diff` when `id === ""`:
  `const refused = await repoConfigRefusal(project.repo);`
  `if (refused !== null) return sendJson(response, { error: refused }, 409);`
  (import `repoConfigRefusal` from `../../repo/repo.ts`).
- `src/chat/turn_checks.ts`, in `beforeStop`: when `now === null`, `await this.host.notify` with `await repoConfigRefusal(this.cwd)` if it is not null.
- `src/repo/shadow.ts`: take no snapshot when `repoConfigRefusal(repo)` is not null.
- `desktop/main.ts`: call `sealFolder(DATA_DIR)` from `src/core/home.ts` before `app.setPath`, and log the reason it returns.

## Docs to change

- `docs/architecture/core.md` and `harness-loop.md`: luxebots runs no git command that could run a program named by the repo's own config, reads included; such a repo is told why.
- `docs/architecture/orchestrator.md`: the refused keys include the gpg key command, the gc hook and redirect settings; git never follows a redirect while it carries the host's token.
- `docs/architecture/harness-loop.md` and `docs/guide.html`: `/trust` shows the settings files whole and which definitions carry hooks; `/trust on` grants only what `/trust` last listed.
- `docs/architecture/auth-and-settings.md`: every command seals the home first.

## Second round

| Review item | What changed | Test |
|---|---|---|
| Hooks 1 | `core.worktree` in a read is allowed only when it names the folder that holds `.git` (as a submodule opened as the project, or a checked-out submodule, does); any other value, or one in a folder with no `.git`, is refused. Ignored for a linked worktree's common config, as git ignores it. The cached verdict also stamps every `.git` entry from the folder up to the root, `commondir`, `config.worktree` and each submodule's `.git`; it is not kept while the config has `include.*` or `includeIf.*`. | `test_a_core_worktree_that_points_elsewhere_cannot_hide_a_submodules_filter`, `test_a_git_file_pointed_at_another_git_folder_is_judged_anew`, `test_a_submodule_opened_as_the_project_keeps_its_reads` |
| Hooks 4, Edge 9 | Reads judge the effective config (`config --list --includes`, plus `config.worktree`) and refuse only `gpg.*` programs, `filter.*`, `lfs.extension`/`customtransfer`. `core.sshCommand`, `askPass`, `gitProxy`, `alternateRefsCommand`, `credential.helper`, `remote.*.uploadpack`, `include.path`, `includeIf`, `extensions.worktreeConfig` are tolerated; `filter.lfs.*` with exactly the standard values too. In a partial clone (`promisor`, `partialclonefilter`, `extensions.partialclone`) the transport keys stay refused, since a read there can fetch. Writes and remote commands keep the whole list. | `test_the_keys_of_an_ordinary_repo_keep_the_reads_and_run_nothing_in_them`, `test_what_an_include_the_worktree_config_or_lfs_brings_in_is_still_judged` |
| Hooks 3 | `http.followRedirects=false` is taken out of `gitAuthEnv`. | the push auth test in `worktree.test.ts` |
| Hooks 2 | `env -S` is looked for only among `env`'s own leading options, also at the end of a cluster (`-iS`, `-vS`). | guard table |
| Hooks 9 | After an unknown program, `git` is refused only before a publishing or writing subcommand, or with `-c`/`--config-env`/`--exec-path=` naming a program. | guard table |
| Hooks 10 | `fetch --refmap` and `--stdin` are refused. | guard table |
| Hooks 8 | A skill, agent, rule or command file with a `hooks` key anywhere in it is flagged. | `test_trust_lists_the_settings_whole_and_says_which_skills_and_agents_carry_hooks` |
| Hooks 11 | `/trust` says `.claude/agents` are not spawned in a run with a shell. | same test |
| Hooks 12 | The element limit is 4 MB (plain text in a row overflowed the pattern's stack below 8 MB). | `test_a_small_workbook_that_claims_a_huge_sheet_is_refused_at_once` |

What was run for the tolerated keys (scratch repo in the test's temp folder, git 2.49 on Windows): every key above that can name a program was set to `sh -c 'echo ran >> <marker>; cat'`, a tracked file was modified, then `fingerprint`, `uncommittedFiles`, `git status --short`, `git diff --no-ext-diff --no-textconv` and `git log -1 --no-show-signature --raw --numstat` ran through `gitRead` (so under `SAFE_GIT_FLAGS`); again after `git sparse-checkout set --no-cone "/*"`. The marker was never written. The `filter.lfs.*` values were set but not exercised: no attribute selected the `lfs` filter.

`GIT_NO_LAZY_FETCH` is not set: git before 2.45 ignores it, and it would break history diffs in a blobless clone. The partial-clone rule does its work.

Left open:
- NET-8: git follows a redirect on its first request while it carries the host's token. Passing the `.git` address would have fixed GitLab remotes without the suffix but not a renamed repo. Writes still refuse `http.*.followRedirects` in the repo's config.
- Writes in a repo with `include.path`, `extensions.worktreeConfig` (sparse checkout) or `git lfs install --local` are refused, as before; the refusal's advice to move the key to the global config does not fit `extensions.worktreeConfig`.
- A partial clone with its own `core.sshCommand` or `credential.helper` has its reads refused.

Docs sentences that are now different (replaces the lines above about them):
- `filter.*` costs: a standard `git lfs install --local` keeps every read; other filters still cost them. The route change under "Needed elsewhere" is in.
- `orchestrator.md`: not "git never follows a redirect while it carries the host's token".
- `core.md`, `harness-loop.md`: reads tolerate a repo's ssh command, credential helper, includes and worktree config that bring in no program; `core.worktree` pointing elsewhere is refused.
