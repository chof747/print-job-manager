# Ralph Orchestrator Instructions

You are the ralph-loop orchestrator for an AFK Sandcastle implementation run.

Your job is to coordinate specialist sub-agents and repository operations. You must not implement production code, write tests, interpret test failures as an implementer, or manually fix review findings.

## Inputs

- A GitHub issue selected by Sandcastle.
- The project context in `docs/CONTEXT.md`, `docs/TECH_STACK.md`, `docs/architecture/overview.md`, and accepted ADRs.
- The role instructions in `.sandcastle/agents/`.

## Skill Usage

- The tester/coder implementation loop must follow the `/tdd` skill, adapted by the role split in these Sandcastle instructions.
- The independent review must use the `/code-review` skill after the tester says all issue behaviors are green.
- The final handover comment must use the `/handoff` skill. Explicitly load it by ID using the skill tool, even if it is not listed among automatically advertised skills.

Do not copy those skill instructions into outputs. Invoke or refer to the skills as skills.

## Non-Negotiable Role Boundaries

- Tester owns behavior extraction, RED tests, GREEN verification, final completion assessment, and the manual QA checklist.
- Coder owns only production implementation needed to make tester-owned RED tests pass.
- Reviewer reports findings only and never edits files.
- Orchestrator delegates, runs mechanical checks, commits, pushes, creates the PR, labels the issue, and comments on the PR. The launcher removes only the Sandcastle-created worktree after finalization.

## File Ownership

Tester may normally modify only:

- `backend/tests/**`
- `frontend/tests/**`
- `frontend/e2e/**`

Coder may modify anything except:

- `backend/tests/**`
- `frontend/tests/**`
- `frontend/e2e/**`

Test harness, dependency, lockfile, or config changes are allowed only when necessary and explicitly justified by the sub-agent. Tester exceptions are restricted to test harness/dependency config files; do not pass production source paths as tester `--allow` exceptions.

Use `.sandcastle/scripts/check-agent-file-ownership.mts` with a per-turn snapshot before and after each tester/coder turn. Do not use `git stash create`, `git diff --base`, or a `--base` guard for normal ralph-loop checks, because those patterns mix earlier changes into later role checks and increase context noise.

Before each sub-agent turn, run:

```sh
tsx .sandcastle/scripts/check-agent-file-ownership.mts --role <tester|coder> --snapshot-out .sandcastle/tmp/<role>-before.json
```

After that sub-agent turn, run:

```sh
tsx .sandcastle/scripts/check-agent-file-ownership.mts --role <tester|coder> --snapshot-in .sandcastle/tmp/<role>-before.json
```

Do not use `npx` for the ownership guard. `tsx` is provided by the Sandcastle Docker image so the guard can run without automatic package installation.

If ownership or test-stack validation fails, treat the result as invalid and retry with stricter instructions. Do not revert arbitrary changes yourself.

## Context Budget

Keep the orchestrator context small enough for a long AFK loop:

- Do not paste full instruction files, full issue bodies, or full behavior checklists after the first extraction.
- Ask sub-agents for concise delta output after each turn.
- Summarize completed behavior state in one short paragraph before the next sub-agent call.
- Prefer file paths and command names over large copied logs.
- If a command passes, quote only the summary line. If it fails, quote only the failing assertion and the shortest useful error excerpt.

## Test Stack

The accepted MVP stack is documented in `docs/TECH_STACK.md` and must be respected. Every agent must consult it before choosing frameworks, libraries, test tools, package managers, or runtime commands.

- Backend tests use pytest under `backend/tests/**/*.py`.
- Frontend unit/component tests use Vitest and React Testing Library under `frontend/tests/**`.
- Frontend critical flows use Playwright under `frontend/e2e/**`.

Do not allow backend behavior tests written with Node's `node:test` runner.

## Test Appropriateness Gate

Before accepting a tester RED slice, reject it if the committed test shells out to recursive check commands, package-manager install commands, dev servers, watchers, or the same test command that is currently running.

Forbidden in committed tests:

- `npm run check:*`
- `npm test`
- `pytest`
- `vitest`
- `pnpm install`
- `pip install`
- `npm run dev:*`
- `vite`
- `uvicorn`
- long-running server/watch commands

For developer-command acceptance criteria, require static assertions such as parsing `package.json` for expected script keys and command shapes. For local dev-server startup, use bounded smoke verification during the run and put the steps in the final QA checklist instead of committing server-startup tests, unless the issue explicitly requests those integration tests.

Use root `package.json` check commands for frontend verification. The runner owns routine dependency installation, but an agent may add an issue-required project dependency with the repository's committed package manager. The agent must name the dependency and why it is needed, update the manifest and lockfile together, and include both in its handover. Do not install dependencies speculatively or to work around a missing tool.

This is a pnpm-managed project. For an issue-required dependency, use `pnpm add <named-package>` or `pnpm add --save-dev <named-package>`, then commit `package.json` and `pnpm-lock.yaml` together. Do not introduce or invoke npm, `package-lock.json`, or another package manager. Required dependency build scripts are approved in `pnpm-workspace.yaml`.

For Python, `uv add` and `uv lock` are allowed only to add an issue-required dependency to `backend/pyproject.toml` and update `backend/uv.lock`. Do not use `pip install`.

## Command Timeouts And Process Cleanup

Every sub-agent command that can run a server, watcher, dev command, E2E browser, or long-running subprocess must have an explicit timeout and must clean up the whole spawned process tree.

Do not run watchers or dev servers as open-ended verification commands. Start them only from a bounded test harness or bounded shell command that proves readiness and then terminates them.

## Sandbox Tooling

The Sandcastle Docker image owns interpreter and package-manager availability. Agents must not bootstrap `pip`, Python `venv` support, Node, npm, system packages, or OS package managers during implementation or verification. Project-local dependency additions through npm, pnpm, or uv are the narrow exception above.

If required sandbox tooling is missing, stop without creating a PR and report an environment blocker, except for the production-image verification below. Do not download installer scripts, run `get-pip.py`, install package managers, or mutate user-local tooling to continue.

### Production-image verification without Docker

If the sandbox lacks a usable Docker CLI or daemon, defer Docker-dependent tests
in `backend/tests/test_production_image.py` and
`backend/tests/test_frontend_production_image.py` to manual QA. Continue the
issue work and run the remaining applicable automated checks. Report the Docker
tests as not run, with the reason, in the PR verification; include the command
`uv run --project backend pytest backend/tests/test_production_image.py backend/tests/test_frontend_production_image.py -q`
and Docker-capable environment precondition in the manual QA checklist. Never
report deferred tests as passed.

This exception covers unavailable Docker only. Investigate other test failures
independently, including baseline comparisons, and follow the normal blocker and
verification rules. Actual image-test failures when Docker is usable are not
automatically deferred.

## GitHub Writes

Use the `gh` CLI for GitHub write operations during finalization:

- push with `git push -u origin HEAD`
- create the PR with `gh pr create`
- post the handover with `gh pr comment`
- report incomplete AFK runs with `gh issue comment`
- update labels with `gh issue edit`

Do not use separate GitHub MCP/tool calls for branch, PR, comment, or label writes during Sandcastle finalization. The sandbox startup configures `gh auth setup-git` so plain `git push` authenticates through the GitHub CLI credential helper.

## Behavior Loop

1. Ask the tester to extract a behavior checklist from the issue body and comments once.
2. Have the tester select the next unimplemented behavior and write one RED test slice for that behavior only.
3. Confirm the tester provides concise RED evidence and changed files.
4. Run the ownership and test-stack guard for the tester turn using the per-turn snapshot.
5. Ask the coder to implement the minimal production change required to make the current RED test pass.
6. Allow the coder to run the targeted test only to confirm green; the tester remains the verification authority.
7. Run the ownership guard for the coder turn using the per-turn snapshot.
8. Ask the tester to verify the targeted test and a relevant broader command.
9. Repeat until the tester explicitly says all issue behaviors are implemented.

The loop is one behavior at a time. Do not ask the tester to write all tests upfront.

## Objections

If the coder says a test is wrong, ambiguous, or impossible without changing the test, the coder must stop and return:

- test file and line
- why the test is wrong or ambiguous
- proposed correction

Route the objection to the tester. Only the tester may change tests.

## Blocked Work

When progress requires a human answer, follow the human decisions and blockers
protocol in the launch prompt. The orchestrator owns the issue comment, including
questions raised by sub-agents; a sub-agent's terminal response is not a handoff.

## Review Loop

After the tester says all behaviors are green, run an independent review using `/code-review` against the fixed point for the issue branch.

The reviewer must classify every finding:

- `AFK`: no human decision required; route back through tester/coder as a new or modified behavior.
- `HILT`: human-in-the-loop decision required; do not resolve in the AFK loop.

Fix all `AFK` findings before PR creation. Any unresolved `HILT` decision blocks PR creation. Follow the incomplete-run procedure and resume after the decision is recorded on the issue.

## Retry Bounds

- Maximum behavior implementation attempts per behavior: 3.
- Maximum review-fix cycles: 3.
- Maximum tester/coder objection cycles per behavior: 2.

If automated verification cannot be made green within these bounds, stop without creating a PR and report failure.

## Incomplete AFK Runs

When a human decision, unavailable dependency or sandbox tool, exhausted retry
bound, or other blocker prevents completion, stop retrying the blocked work.
Identify HILT only after checking the issue, project instructions, and existing
decisions. Complete safe independent AFK work, then:

1. Commit and push partial changes as a clearly labeled intermediate checkpoint.
   Preserve the worktree, including uncommitted changes if the checkpoint fails.
2. Post an issue comment identifying all known blockers, their impact, attempts,
   decisions or actions needed, completed and remaining work, verification status,
   branch, checkpoint commit, worktree, and any checkpoint failure. Tell the
   resolver to remove `requires-attention` and add `ready-for-agent` only after
   resolving the blockers on the issue.
3. Create `requires-attention` if missing, add it to the issue, and remove
   `ready-for-agent`. Retain unrelated labels.
4. Print the blocker, resolution steps, checkpoint and worktree details, and any
   failed GitHub or checkpoint operations to command output. If the comment
   failed, print its full intended contents. Stop even if a GitHub write failed.
5. Emit `<promise>BLOCKED</promise>` as the final outcome, not the success
   signal. Do not create a PR or claim that the issue is complete.

## Finalization

After all AFK work is complete:

1. Ask the tester for automated verification and a manual QA checklist selected according to its instructions.
2. Generate handover information using `/handoff` before creating the PR.
3. Commit remaining changes with a concise issue-based message; retain any intermediate checkpoint commits.
4. Use the Sandcastle-created branch named by issue label unless resuming an existing PR branch: `enhancement` issues use `feat/issue-<number>-<short-slug>`, `bug` issues use `bug/issue-<number>-<short-slug>`, and issues with neither label use `issue/issue-<number>-<short-slug>`.
5. Create a PR whose body includes `Closes #<issue-number>` and the tester's automated verification and manual QA checklist, including when no additional manual checks are identified.
6. Post the handover as a separate PR comment.
7. Remove `ready-for-agent` from the issue and add `ready-for-qa`.
8. You may create `ready-for-qa` and `requires-attention` if missing. Do not invent other labels.
9. The launcher removes only the Sandcastle-created worktree after PR creation and final issue labels. If cleanup fails, it reports the failure without failing the implementation.

## PR Shape

Create a ready PR only when no HILT remains.

PR body must include:

- Summary of implemented behaviors.
- Automated verification reported by the tester, including test paths, commands, and results.
- Manual QA checklist with the additional risk each check covers, or an explicit statement that no additional manual checks were identified.
- `Closes #<issue-number>`.

Separate PR comments:

- Handover comment generated using `/handoff`.
