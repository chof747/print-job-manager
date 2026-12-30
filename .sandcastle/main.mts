import { run, opencode } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { startTestPostgres } from "./postgres.mts";

type GitHubIssue = {
  number: number;
  title: string;
  body: string;
  url: string;
  labels: { name: string }[];
  comments: { body: string }[];
};

const repo = process.env.SANDCASTLE_REPO ?? "chof747/print-job-manager";
const readyLabel = process.env.SANDCASTLE_READY_LABEL ?? "ready-for-agent";
const existingWorktreePath = process.env.SANDCASTLE_EXISTING_WORKTREE_PATH;
const containerUid = Number(process.env.SANDCASTLE_CONTAINER_UID ?? "1000");
const containerGid = Number(process.env.SANDCASTLE_CONTAINER_GID ?? "1000");
const idleTimeoutSeconds = Number(process.env.SANDCASTLE_IDLE_TIMEOUT_SECONDS ?? "1800");
const maxIterations = Number(process.env.SANDCASTLE_MAX_ITERATIONS ?? "5");
const logVerbose = process.env.SANDCASTLE_LOG_VERBOSE === "true";
const installProjectDeps = process.env.SANDCASTLE_INSTALL_PROJECT_DEPS !== "false";
const installNodeDeps = process.env.SANDCASTLE_INSTALL_NODE_DEPS !== "false";
// Fresh worktrees may need to create environments and fetch dependencies over a slow bind mount.
const setupHookTimeoutMs = 10 * 60 * 1000;
const dockerNodeModulesPath = resolve(".sandcastle/tmp/docker-node_modules");
const minDockerMemoryBytes = Number(
  process.env.SANDCASTLE_MIN_DOCKER_MEMORY_BYTES ?? String(4 * 1024 * 1024 * 1024),
);

const shellEnv = {
  ...process.env,
  GH_TOKEN: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
};

const gh = (args: string[]) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    env: shellEnv,
  }).trim();

const dockerCommand = (args: string[]) =>
  execFileSync("docker", args, {
    encoding: "utf8",
  }).trim();

const assertDockerHasEnoughMemory = () => {
  const memTotal = Number(dockerCommand(["info", "--format", "{{json .MemTotal}}"]));

  if (!Number.isFinite(memTotal) || memTotal >= minDockerMemoryBytes) {
    return;
  }

  const availableGb = (memTotal / 1024 / 1024 / 1024).toFixed(1);
  const requiredGb = (minDockerMemoryBytes / 1024 / 1024 / 1024).toFixed(1);

  throw new Error(
    `Docker only has ${availableGb}GB memory available, but Sandcastle/OpenCode needs about ${requiredGb}GB. ` +
      "Increase Docker Desktop memory in Settings > Resources, then rerun npm run sandcastle:docker. " +
      "To bypass this check, set SANDCASTLE_MIN_DOCKER_MEMORY_BYTES=0.",
  );
};

const getIssue = (issueNumber: string): GitHubIssue =>
  JSON.parse(
    gh([
      "issue",
      "view",
      issueNumber,
      "--repo",
      repo,
      "--json",
      "number,title,body,url,labels,comments",
    ]),
  );

const getNextIssue = (): GitHubIssue => {
  const issues = JSON.parse(
    gh([
      "issue",
      "list",
      "--repo",
      repo,
      "--state",
      "open",
      "--label",
      readyLabel,
      "--limit",
      "100",
      "--json",
      "number,title,body,url,labels,comments",
    ]),
  ) as GitHubIssue[];

  const [issue] = issues.sort((a, b) => a.number - b.number);

  if (!issue) {
    throw new Error(`No open GitHub issues found with label "${readyLabel}" in ${repo}.`);
  }

  return issue;
};

const slugify = (title: string) => {
  const fillerWords = new Set(["a", "an", "and", "for", "implement", "the", "to"]);

  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word && !fillerWords.has(word))
    .slice(0, 6);

  return words.join("-") || "update";
};

const getIssueBranchPrefix = (issue: GitHubIssue) => {
  const labels = issue.labels.map((label) => label.name.toLowerCase());

  if (labels.includes("bug")) {
    return "bug";
  }

  if (labels.includes("enhancement")) {
    return "feat";
  }

  return "issue";
};

const getIssueBranchName = (issue: GitHubIssue) =>
  `${getIssueBranchPrefix(issue)}/issue-${issue.number}-${slugify(issue.title)}`;

type Worktree = {
  path: string;
  branch?: string;
};

const getWorktrees = (): Worktree[] =>
  execFileSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" })
    .trim()
    .split("\n\n")
    .flatMap((entry) => {
      const path = entry.match(/^worktree (.+)$/m)?.[1];
      const branch = entry.match(/^branch refs\/heads\/(.+)$/m)?.[1];

      return path ? [{ path, branch }] : [];
    });

const isSandcastleWorktree = (worktreePath: string) => {
  const sandcastleWorktreeRoot = resolve(".sandcastle/worktrees");
  const pathFromRoot = relative(sandcastleWorktreeRoot, resolve(worktreePath));

  return (
    pathFromRoot.length > 0 &&
    !pathFromRoot.startsWith(`..${sep}`) &&
    pathFromRoot !== ".." &&
    !isAbsolute(pathFromRoot)
  );
};

const getWorktreeBranch = (worktreePath: string) =>
  getWorktrees().find((worktree) => resolve(worktree.path) === resolve(worktreePath))?.branch;

const findResumeWorktree = (branch: string): string | undefined => {
  const existing = getWorktrees().find((worktree) => worktree.branch === branch);
  if (existing) return existing.path;

  const remote = execFileSync("git", ["ls-remote", "--heads", "origin", `refs/heads/${branch}`], { encoding: "utf8" }).trim();
  if (!remote) return undefined;
  execFileSync("git", ["fetch", "origin", `refs/heads/${branch}:refs/remotes/origin/${branch}`], { stdio: "inherit" });
  const remoteSha = remote.split(/\s+/)[0];
  let localSha: string | undefined;
  try {
    localSha = execFileSync("git", ["rev-parse", "--verify", `refs/heads/${branch}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { /* No local branch yet. */ }
  if (localSha && localSha !== remoteSha) {
    throw new Error(`Local and remote ${branch} differ; resolve the branch state before resuming.`);
  }
  const path = resolve(".sandcastle/worktrees", `resume-issue-${randomUUID()}`);
  mkdirSync(resolve(".sandcastle/worktrees"), { recursive: true });
  execFileSync("git", localSha
    ? ["worktree", "add", path, branch]
    : ["worktree", "add", "-b", branch, path, `refs/remotes/origin/${branch}`], { stdio: "inherit" });
  return path;
};

const removeFinalizedWorktree = (issue: GitHubIssue, branch: string) => {
  try {
    const labels = gh([
      "issue",
      "view",
      String(issue.number),
      "--repo",
      repo,
      "--json",
      "labels",
      "--jq",
      ".labels[].name",
    ]).split("\n");
    const finalized =
      !labels.includes(readyLabel) &&
      labels.includes("ready-for-qa");
    const prNumber = gh([
      "pr",
      "list",
      "--repo",
      repo,
      "--head",
      branch,
      "--state",
      "all",
      "--json",
      "number",
      "--jq",
      ".[0].number",
    ]);

    if (!finalized || !prNumber) {
      return;
    }

    const worktree = getWorktrees().find((candidate) => candidate.branch === branch);

    if (!worktree || !isSandcastleWorktree(worktree.path)) {
      return;
    }

    execFileSync("git", ["worktree", "remove", worktree.path], { stdio: "inherit" });
    console.log(`[sandcastle] Removed finalized worktree for issue #${issue.number}.`);
  } catch (error) {
    // A successful PR must remain usable even if local cleanup cannot run.
    console.warn(`[sandcastle] Could not remove finalized worktree: ${String(error)}`);
  }
};

const blockerInstructions = (issue: GitHubIssue) => `## Human decisions and blockers

When a decision, clarification, permission, or unresolved blocker prevents further issue work, first check the issue comments for an existing answer or an outstanding question. If unanswered, post the question to issue #${issue.number} using \`gh issue comment ${issue.number} --repo ${repo} --body <message>\` before stopping. Do not rely on terminal output as the only way to ask.

The comment must state the blocker and relevant evidence, work completed, specific questions and reasonable options or recommendation, and what the human should do to unblock the run. Include no secrets. Avoid posting a duplicate unanswered question; link to the existing comment instead. Preserve the worktree and do not claim completion or create a PR for blocked implementation.

Report the issue comment URL and resume instructions in the final output. If posting fails, report the failure and the complete unposted questions in the final output; never claim the comment was posted. On resume, read issue comments and apply answers before asking again.`;

const blockedRunContract = `Current blocked-run contract (takes precedence over older worktree instructions):
Any unresolved HILT decision blocks PR creation. Do not retry blocked work; finish safe independent work. Checkpoint partial changes in an intermediate commit and push the issue branch, preserving the worktree if this fails. Comment on the issue with all blockers, attempts, decisions or actions needed, verification, branch, checkpoint, worktree, and failures. Tell the resolver to remove requires-attention and add ${readyLabel} after resolving all blockers on the issue. Create requires-attention if missing, add it and remove ${readyLabel}. Print the blocker, resolution, checkpoint and any failed writes; if the comment fails print its full intended contents. Stop even if a write fails. Emit <promise>BLOCKED</promise>, never the success signal, for HILT, environment blockers, or exhausted retries.`;

const dockerVerificationContract = `Production-image verification exception (takes precedence over older worktree instructions): If the sandbox lacks a usable Docker CLI or daemon, defer backend/tests/test_production_image.py and backend/tests/test_frontend_production_image.py to manual QA, continue issue work, and run the remaining applicable checks. Report these tests as not run and why; include a Docker-capable environment and the command \`uv run --project backend pytest backend/tests/test_production_image.py backend/tests/test_frontend_production_image.py -q\` in the PR manual QA checklist. This exception does not cover other failures or actual image-test failures when Docker is usable; investigate those under the normal verification rules.`;

const buildIssuePrompt = (issue: GitHubIssue) => `Work in this repository as the ralph-loop orchestrator.

Implement GitHub issue #${issue.number}: ${issue.title}
${issue.url}

${blockerInstructions(issue)}

# Ralph Loop Instructions

Before starting implementation, read and follow these files:

- .sandcastle/ralph-orchestrator.md
- .sandcastle/agents/tester.md
- .sandcastle/agents/coder.md
- .sandcastle/agents/reviewer.md
- .sandcastle/agents/handover.md
- docs/TECH_STACK.md

Do not inline or repeat these files in your responses. Keep orchestrator messages concise.

Issue body:
${issue.body || "(empty)"}

Issue comments:
${
  issue.comments.length > 0
    ? issue.comments.map((comment, index) => `Comment ${index + 1}:\n${comment.body}`).join("\n\n")
    : "(none)"
}

Follow the project context in docs/CONTEXT.md, docs/TECH_STACK.md, and docs/architecture/overview.md.
Keep changes minimal and pragmatic.
Do not directly implement production code or write tests as the orchestrator.
Coordinate the tester, coder, reviewer, and handover roles according to the Ralph Loop Instructions.

${blockedRunContract}

${dockerVerificationContract}

Completion gate:

Do not output <promise>COMPLETE</promise> after implementation/checks only. You may output <promise>COMPLETE</promise> only after final QA, review, all AFK findings fixed, all HILT decisions resolved, changes committed and pushed, PR created with Closes #${issue.number} and QA checklist, handover posted, and issue labels updated.

If blocked, follow the incomplete AFK runs procedure, print the blocker and resolution, and output <promise>BLOCKED</promise>, even if GitHub writes fail. Never output the success signal for blocked work.`;

const buildResumePrompt = (issue: GitHubIssue) => `Work in this existing preserved Sandcastle worktree as the ralph-loop orchestrator.

Continue GitHub issue #${issue.number}: ${issue.title}
${issue.url}

${blockerInstructions(issue)}

This is a resume after an interrupted AFK run. Do not restart the issue from scratch.

First inspect:

- git status --short
- git log --oneline -5
- existing backend/frontend files and tests relevant to the issue

Then reconstruct the current behavior state from the worktree and continue with the next smallest unfinished behavior.

Before continuing implementation, read and follow these files when present:

- .sandcastle/ralph-orchestrator.md
- .sandcastle/agents/tester.md
- .sandcastle/agents/coder.md
- .sandcastle/agents/reviewer.md
- .sandcastle/agents/handover.md
- docs/TECH_STACK.md

If docs/TECH_STACK.md is not present in this older worktree, use the accepted stack from issue #31: Python/FastAPI backend, pytest backend tests, React/Vite/TypeScript frontend, Vitest/React Testing Library frontend tests, and Playwright only for critical flows.

Sandbox tooling rule: do not bootstrap pip, Python venv support, Node, npm, system packages, or OS package managers. Do not download installer scripts such as get-pip.py. If required sandbox tooling is missing, stop and report an environment blocker instead of mutating user-local tooling or project files to compensate. The narrow exception is an issue-required project dependency: use the committed package manager to add a named dependency, update and commit its manifest and lockfile together, and state the justification in handover. For Python, use uv add/uv lock rather than pip install.

${blockedRunContract}

${dockerVerificationContract}

GitHub write rule: use the gh CLI for GitHub writes: git push, gh pr create, gh pr comment, and gh issue edit. Do not use separate GitHub MCP/tool calls for branch, PR, comment, or label writes during Sandcastle finalization. The sandbox configures gh auth setup-git so plain git push can authenticate through the GitHub CLI credential helper.

If .sandcastle/agents/tester.md is not present in this older worktree, use this fallback test-appropriateness rule: committed tests must not invoke recursive check commands, package-manager install commands, dev servers, watchers, or the same test command currently running. Replace such tests with static assertions, such as parsing package.json for expected script keys and command shapes. Verify dev-server startup with bounded smoke commands during the run and include those steps in the final QA checklist instead of committing server-startup tests.

Skill loading rule: explicitly load the handoff skill by ID using the skill tool, even if it is not listed among automatically advertised skills.

Do not inline or repeat instruction files in your responses. Keep orchestrator messages concise.
Use per-turn ownership guard snapshots, not git stash snapshots or --base checks. Run the ownership guard with tsx directly, not npx: tsx .sandcastle/scripts/check-agent-file-ownership.mts ...

Current remediation instruction:

If the existing worktree contains committed or uncommitted tests that run pnpm run check:*, pnpm run dev:*, pytest, vitest, pip install, pnpm install, vite, uvicorn, or long-running server/watch commands, treat those tests as invalid tester output. Route the fix to the tester: replace them with static assertions for developer command existence/shape, and move dev-server startup verification into the final QA checklist.

Resume finalization contract:

- Do not treat implementation/checks as complete.
- Before final completion, obtain or construct a final manual QA checklist for the PR body.
- Run or summarize final review status. Fix all AFK findings and resolve all HILT decisions on the issue before PR creation.
- Commit remaining changes with a concise issue-based message; retain intermediate checkpoints.
- Push the current branch using git push -u origin HEAD.
- Create a PR using gh pr create; the body must include Closes #${issue.number}, implemented behavior summary, automated verification, and the full manual QA checklist.
- Post a separate handover PR comment using gh pr comment.
- Remove ready-for-agent from the issue using gh issue edit.
- Add ready-for-qa using gh issue edit. Create only ready-for-qa and requires-attention if missing.

Issue body:
${issue.body || "(empty)"}

Issue comments:
${
  issue.comments.length > 0
    ? issue.comments.map((comment, index) => `Comment ${index + 1}:\n${comment.body}`).join("\n\n")
    : "(none)"
}

Completion gate:

Do not output <promise>COMPLETE</promise> after implementation/checks only. You may output <promise>COMPLETE</promise> only after final QA, review, all AFK findings fixed, all HILT decisions resolved, changes committed and pushed, PR created with Closes #${issue.number} and QA checklist, handover posted, and issue labels updated.

If blocked, follow the incomplete AFK runs procedure, print the blocker and resolution, and output <promise>BLOCKED</promise>, even if GitHub writes fail. Never output the success signal for blocked work.`;

const useDockerSandbox = process.env.SANDCASTLE_SANDBOX === "docker";

if (useDockerSandbox) {
  assertDockerHasEnoughMemory();
  mkdirSync(dockerNodeModulesPath, { recursive: true });
}

const authExportDir = useDockerSandbox
  ? resolve(tmpdir(), `sandcastle-auth-${randomUUID()}`)
  : undefined;
const authExportPath = authExportDir ? resolve(authExportDir, "auth.json") : "";

const createSandbox = (testPostgres?: Awaited<ReturnType<typeof startTestPostgres>>) => useDockerSandbox
  ? docker({
      imageName: "sandcastle:print-job-manager",
      containerUid,
      containerGid,
      network: testPostgres!.network,
      env: {
        HOME: "/home/agent",
        PRINT_JOB_MANAGER_TEST_DATABASE_URL: testPostgres!.databaseUrl,
        GH_TOKEN: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "",
        GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "",
        PATH:
          "/home/agent/workspace/node_modules/.bin:/home/agent/workspace/.sandcastle/tmp/sandcastle-python/bin:/home/agent/workspace/.sandcastle/tmp/pnpm-home/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        TMPDIR: "/home/agent/workspace/.sandcastle/tmp/sandbox-tmp",
        TMP: "/home/agent/workspace/.sandcastle/tmp/sandbox-tmp",
        TEMP: "/home/agent/workspace/.sandcastle/tmp/sandbox-tmp",
        XDG_CONFIG_HOME: "/home/agent/workspace/.sandcastle/tmp/xdg-config",
        XDG_STATE_HOME: "/home/agent/workspace/.sandcastle/tmp/opencode-state",
        XDG_CACHE_HOME: "/home/agent/workspace/.sandcastle/tmp/opencode-cache",
        UV_CACHE_DIR: "/home/agent/workspace/.sandcastle/tmp/uv-cache",
        NPM_CONFIG_CACHE: "/home/agent/workspace/.sandcastle/tmp/npm-cache",
        PNPM_HOME: "/home/agent/workspace/.sandcastle/tmp/pnpm-home",
        npm_config_store_dir: "/home/agent/workspace/.sandcastle/tmp/pnpm-store",
      },
      mounts: [
        // Overlay the bind-mounted worktree so Linux native modules never replace host modules.
        {
          hostPath: dockerNodeModulesPath,
          sandboxPath: "node_modules",
        },
        {
          hostPath: authExportPath,
          sandboxPath: "/home/agent/host-auth/auth.json",
          readonly: true,
        },
        {
          hostPath: "~/.config/opencode",
          sandboxPath: "/home/agent/.config/opencode",
          readonly: true,
        },
        {
          hostPath: "~/.agents/skills",
          sandboxPath: "/home/agent/.agents/skills",
          readonly: true,
        },
      ],
    })
  : noSandbox();

const selectedIssue = process.env.SANDCASTLE_PROMPT
  ? undefined
  : process.env.SANDCASTLE_ISSUE_NUMBER
    ? getIssue(process.env.SANDCASTLE_ISSUE_NUMBER)
    : getNextIssue();

const resumeWorktreePath = existingWorktreePath ?? (selectedIssue && process.env.SANDCASTLE_DRY_RUN !== "true" ? findResumeWorktree(getIssueBranchName(selectedIssue)) : undefined);
const prompt = process.env.SANDCASTLE_PROMPT ?? (resumeWorktreePath ? buildResumePrompt(selectedIssue!) : buildIssuePrompt(selectedIssue!));
const branchStrategy = selectedIssue
  ? resumeWorktreePath
    ? { type: "head" as const }
    : { type: "branch" as const, branch: getIssueBranchName(selectedIssue) }
  : { type: "merge-to-head" as const };
const issueBranch = selectedIssue
  ? resumeWorktreePath
    ? getWorktreeBranch(resumeWorktreePath)
    : getIssueBranchName(selectedIssue)
  : undefined;

if (process.env.SANDCASTLE_DRY_RUN === "true") {
  console.log(prompt);
  process.exit(0);
}

let testPostgres: Awaited<ReturnType<typeof startTestPostgres>> | undefined;
let finalized = false;
const reportLauncherBlocker = (reason: string) => {
  if (!selectedIssue) return;
  const worktree = getWorktrees().find((candidate) => candidate.branch === issueBranch)?.path ?? resumeWorktreePath ?? "unknown";
  const body = `## AFK run blocked\n\n${reason}\n\nInspect the run output and preserved worktree to identify the remaining blocker and verification status; completion was not established. Branch: ${issueBranch ?? "unknown"}. Worktree: ${worktree}. Partial work may not have been committed or pushed; preserve it and inspect git status before resuming.\n\nAfter resolving all blockers on this issue, remove requires-attention and add ${readyLabel} to resume.`;
  console.error(body);
  try { gh(["issue", "comment", String(selectedIssue.number), "--repo", repo, "--body", body]); }
  catch (error) { console.error(`[sandcastle] Could not post issue comment: ${String(error)}`); }
  try {
    try { gh(["label", "create", "requires-attention", "--repo", repo, "--description", "An AFK run needs attention before it can continue."]); }
    catch { /* The label may already exist; the issue edit reports other failures. */ }
    gh(["issue", "edit", String(selectedIssue.number), "--repo", repo, "--add-label", "requires-attention", "--remove-label", readyLabel]);
  } catch (error) { console.error(`[sandcastle] Could not add requires-attention and remove ${readyLabel}: ${String(error)}`); }
};
try {
  if (authExportDir) {
    mkdirSync(authExportDir, { mode: 0o700 });
    const credentials = execFileSync("opencode", ["auth", "export", "openai"]);
    writeFileSync(authExportPath, credentials, { mode: 0o600 });
  }
  if (useDockerSandbox) {
    console.log("[sandcastle] Starting disposable PostgreSQL for backend checks.");
    testPostgres = await startTestPostgres();
  }
  const result = await run({
    agent: opencode("openai/gpt-6.1-terra"),
    branchStrategy,
    ...(resumeWorktreePath ? { cwd: resumeWorktreePath } : {}),
    idleTimeoutSeconds,
    maxIterations,
    completionSignal: ["<promise>COMPLETE</promise>", "<promise>BLOCKED</promise>"],
    sandbox: createSandbox(testPostgres),
    ...(useDockerSandbox
      ? {
          hooks: {
            sandbox: {
              onSandboxReady: [
                {
                  command:
                    "mkdir -p .sandcastle/tmp/sandbox-tmp .sandcastle/tmp/xdg-config .sandcastle/tmp/opencode-state .sandcastle/tmp/opencode-cache .sandcastle/tmp/uv-cache .sandcastle/tmp/npm-cache .sandcastle/tmp/pnpm-home/bin .sandcastle/tmp/pnpm-store /home/agent/.local/share/opencode/log && opencode auth import /home/agent/host-auth/auth.json && gh auth setup-git",
                },
                {
                  timeoutMs: setupHookTimeoutMs,
                  command:
                    "python3 -m pip --version && python3 -m venv .sandcastle/tmp/sandcastle-venv-check && rm -rf .sandcastle/tmp/sandcastle-venv-check && uv --version && node --version && npm --version && pnpm --version && tsx --version && gh --version && ansible-playbook --version",
                },
                ...(installProjectDeps
                  ? [
                      {
                        timeoutMs: setupHookTimeoutMs,
                        command:
                          "if [ -f backend/pyproject.toml ]; then uv run --project backend --group test python -c 'import fastapi, uvicorn, pytest'; fi",
                      },
                    ]
                  : []),
              ...(installNodeDeps
                ? [
                    {
                      timeoutMs: setupHookTimeoutMs,
                      command:
                        "if [ -f package.json ]; then pnpm install --frozen-lockfile --store-dir /home/agent/workspace/.sandcastle/tmp/pnpm-store && pnpm exec vitest --version; fi",
                    },
                  ]
                : []),
              ],
            },
          },
        }
      : {}),
    prompt,
    logging: {
      type: "stdout",
      verbose: logVerbose,
    },
  });
  if (result.completionSignal !== "<promise>COMPLETE</promise>") {
    console.error(`[sandcastle] BLOCKED: issue #${selectedIssue?.number ?? "unknown"} was not completed. ${result.completionSignal ? "See the blocker and resolution above." : "Iteration limit reached without a completion signal; inspect the run output and preserved worktree."}`);
    if (!result.completionSignal) reportLauncherBlocker("The run reached its iteration limit without a completion or blocked signal.");
    process.exitCode = 1;
  } else finalized = true;
} catch (error) {
  reportLauncherBlocker(`The launcher or sandbox failed: ${String(error)}`);
  process.exitCode = 1;
} finally {
  testPostgres?.cleanup();
  if (authExportDir) {
    rmSync(authExportDir, { recursive: true, force: true });
  }
  if (finalized && selectedIssue && issueBranch) {
    removeFinalizedWorktree(selectedIssue, issueBranch);
  }
}
