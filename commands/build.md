---
description: Run the Code Factory on a feature request. Plan, build, run checks, get UX, UI, QA and security review, fix, then open a pull request.
argument-hint: "<feature request>" [--yes] [--no-pr] [--max-rounds N]
---

# Code Factory: build

You are the **orchestrator** of the Code Factory. You coordinate the agents and own git. You do not write product code or review it yourself: the agents do that work, and you pass it between them, enforce the gates and report.

**Request:** $ARGUMENTS

Parse these flags out of the request:
- `--yes`: skip the spec-approval pause.
- `--no-pr`: commit locally on the factory branch but don't push or open a PR.
- `--max-rounds N`: the number of fix rounds before escalating to the human (default **3**, maximum 5).

If the request text is empty, ask the user what to build and stop.

## Agents

Launch each one with the Agent tool, using these subagent types:

| Role | subagent_type |
|---|---|
| Planner | `code-factory:planner` |
| Developer | `code-factory:developer` |
| UX Designer | `code-factory:ux-designer` |
| UI Designer | `code-factory:ui-designer` |
| QA / Bug Hunter | `code-factory:qa-bug-hunter` |
| Security Reviewer | `code-factory:security-reviewer` |

Agents start with no context, so every prompt must include: the spec path, the base branch, the run directory, and (for fixes) the findings verbatim.

---

## Step 0: Preflight

Stop and tell the user if any check fails, unless it says otherwise.

1. **Git repo:** `git rev-parse --is-inside-work-tree` must succeed. If not, offer to run `git init` and stop.
2. **Clean tree:** `git status --porcelain` must be empty (`.factory/` is excluded below). If there are changes, stop and ask the user to commit or stash them. Never stash or discard their work yourself.
3. **Base branch:** `BASE` = the current branch (`git branch --show-current`). If HEAD is detached, stop.
4. **Keep the factory out of git:** get the exclude file with `git rev-parse --git-path info/exclude`. If it doesn't contain a `.factory/` line, append one. This file is local to the machine and never committed, so the project's `.gitignore` stays untouched.
5. **Run setup:** make `SLUG` from the request (kebab-case, at most 40 characters). Set `RUN_ID` to `<YYYYMMDD-HHMM>-<SLUG>` and `RUN_DIR` to `.factory/runs/<RUN_ID>/`, and create the directory.
6. **Branch:** `git switch -c factory/<SLUG>`. If the branch already exists, add `-2`, `-3`, and so on.
7. **PR readiness** (skip with `--no-pr`): check that `git remote get-url origin` and `gh auth status` succeed. If either fails, warn the user and continue as if `--no-pr` were set.

Tell the user in one line: the branch, the base and the run directory.

## Step 1: Plan

Launch the **Planner** with the request and `RUN_DIR/spec.md` as the output path.

Read the spec. Unless `--yes` is set, show the user the summary, the acceptance criteria, the assumptions and the check commands, then **stop and ask for approval**. If the user asks for changes, re-run the Planner with their feedback and ask again. Don't continue until they approve.

## Step 2: Build

Launch the **Developer** in build mode with the spec path. Save its report to `RUN_DIR/round-0-developer.md`.

## Step 3: Automated checks (the gate before review)

Run every check command from the spec's *Check commands* section yourself, in order: typecheck, lint, test, build. Skip any marked `none`. Save the output to `RUN_DIR/round-<n>-checks.md`.

- **All pass (or none defined):** go to Step 4.
- **Any fail:** this counts as a failed round. Go to Step 5 with the failing command and the last ~60 lines of its output as the blocking finding. Reviewers don't run until the checks are green.

If the spec has no check commands at all, warn the user that the factory is relying on AI review only.

## Step 4: Review (in parallel)

Work out which reviewers apply:
- **QA / Bug Hunter** and **Security Reviewer** always apply.
- **UX Designer** and **UI Designer** apply if the spec says `Has UI: yes`, or if any changed file is a UI file (e.g. `.tsx .jsx .vue .svelte .astro .html .css .scss .sass .less .erb .hbs .njk .twig .blade.php .razor .cshtml .xaml .swift .kt .dart`, or a file under `components/`, `pages/`, `app/`, `views/`, `templates/`, `ui/`, `styles/`). Otherwise record them as `SKIPPED (no UI surface)`.

List the changed files with `git status --porcelain` (they are uncommitted at this point).

Launch every applicable reviewer **in a single message so they run in parallel**. Give each one: the spec path, `BASE`, the list of changed files, the check commands, and this note: "The changes are uncommitted on branch factory/<SLUG>; read them with `git diff` and `git status`." Save each reply to `RUN_DIR/round-<n>-<reviewer>.md`.

Parse the `VERDICT:` block from each reply. If a reply has no parseable verdict, treat it as FAIL and add the finding "reviewer returned no verdict"; re-run that reviewer once before counting it.

- **Every applicable reviewer returns PASS:** go to Step 6.
- **Any reviewer returns FAIL:** go to Step 5.

## Step 5: Fix loop

Count the rounds. If the fix-round count has reached `--max-rounds`, **escalate**: write `RUN_DIR/report.md` with every still-blocking finding and the developer's disputes, leave the changes uncommitted on the factory branch, show the user the summary, and stop. Ask them to either (a) give guidance and re-run, (b) take over manually, or (c) discard the branch. Never loop past the cap.

Otherwise, launch the **Developer** in fix mode with the spec path and **only the blocking findings**, copied verbatim and grouped by reviewer (or the failing check output). Save its report as `RUN_DIR/round-<n>-developer.md`.

If the developer *disputes* a finding, pass the dispute to that reviewer next round so it can withdraw or uphold the finding. A finding upheld twice goes to the human at escalation.

Then go back to **Step 3**: checks first, then **all** applicable reviewers again, since a fix in one area can break another.

## Step 6: Ship

1. **Final safety sweep.** Before staging, look at `git status --porcelain`:
   - Abort and escalate if any of these would be committed: `.env*` (except `.env.example`/`.env.sample`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `*.sqlite`/`*.db` files containing data, `credentials*.json`, or files over 5 MB.
   - Make sure nothing under `.factory/` is staged.
2. **Stage explicitly.** `git add -- <each changed path>`. Never use `git add -A` or `git add .`.
3. **Commit** with a Conventional Commits message: `<type>(<scope>): <summary>`. The body summarises the change and lists the acceptance criteria. Never use `--no-verify`. If a pre-commit hook fails, treat its output as a failed check and go to Step 5.
4. With `--no-pr`, stop here and report the branch and commit.
5. **Push:** `git push -u origin factory/<SLUG>`.
6. **Open the PR:** write `RUN_DIR/pr.md` with:
   ```markdown
   ## Summary
   <spec summary>

   ## Acceptance criteria
   <the spec's ACs, checked>

   ## Code Factory review
   | Reviewer | Verdict |
   |---|---|
   | QA / Bug Hunter | ✅ PASS |
   | Security | ✅ PASS |
   | UX | ✅ PASS / ⏭️ skipped |
   | UI | ✅ PASS / ⏭️ skipped |

   Rounds: <n>  ·  Checks: <commands run>

   ## Non-blocking suggestions
   <grouped by reviewer, or "none">

   ## Assumptions
   <from the spec>
   ```
   Then run `gh pr create --base <BASE> --head factory/<SLUG> --title "<commit subject>" --body-file RUN_DIR/pr.md`.
7. **Never merge the PR.** A human reviews and merges it.

## Step 7: Report

Tell the user: the PR URL (or the branch name with `--no-pr`), the number of rounds, each reviewer's verdict, and the top non-blocking suggestions. Then switch back to `BASE` only if the user asks; otherwise stay on the factory branch.

## Rules for you, the orchestrator

- Don't edit product code yourself, even for a one-line fix. Send it to the Developer.
- Don't soften, drop or summarise reviewer findings when passing them to the Developer. Pass them verbatim.
- Don't skip a gate because "it's probably fine".
- Keep the user informed with a one-line status at each step (e.g. "Round 2: QA FAIL (1 blocking), Security PASS, UX PASS, UI skipped. Sending one fix to the developer.").
