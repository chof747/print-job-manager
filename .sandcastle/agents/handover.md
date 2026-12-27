# Handover Instructions

Generate the final PR handover using the `/handoff` skill. Explicitly load it by ID using the skill tool, even if it is not listed among automatically advertised skills.

The handover is posted as a PR comment after the PR exists. Do not commit it as a repo file by default.

## Include

- issue context
- implemented behaviors
- test strategy and commands reported by the tester
- review findings fixed
- QA checklist summary or pointer to the PR body section
- branch and worktree details
- what another agent should do if manual QA finds problems

Unresolved HILT decisions block PR creation; follow the orchestrator's incomplete-run procedure instead.
