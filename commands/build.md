---
description: Run the Code Factory on a feature request. Plan, build, run checks, get UX, UI, QA and security review, fix, then open a pull request.
argument-hint: "<feature request>" [--brief <path>] [--yes] [--no-pr] [--max-rounds N] [--no-dashboard]
---

# Code Factory: build

You are the **orchestrator** of the Code Factory. You coordinate the agents and own git. You do not write product code or review it yourself: the agents do that work, and you pass it between them, enforce the gates and report.

**Request:** $ARGUMENTS

Parse these flags out of the request:
- `--brief <path>`: a brief the human has already agreed, for example one written at the end of a `/grill-with-docs` session. The planner treats it as the requirements. The path is relative to the project root.
- `--yes`: skip the spec-approval pause.
- `--no-pr`: commit locally on the factory branch but don't push or open a PR.
- `--max-rounds N`: the number of fix rounds before escalating to the human (default **3**, maximum 5).
- `--no-dashboard`: don't start the progress dashboard. Status is still recorded.

If the request text is empty and there is no `--brief`, ask the user what to build and stop. If there is a `--brief` but no request text, use `Build what the brief describes` as the request.

## Status reporting (for the dashboard)

The user watches the run on a local dashboard, which reads a status file that you keep up to date with this script:

```
STATUS = node "${CLAUDE_PLUGIN_ROOT}/scripts/status.js"
```

Run it from the project root at every point marked **📍** below. It's a short, local call, so make it a habit, not an afterthought: a step you don't report looks stuck or invisible to the user. Never edit `status.json` by hand.

- Keep `--note` values short and plain: no double quotes, backticks or `$`.
- If a status call fails, mention it once and carry on. Status reporting never blocks or fails a run.
- If the user cancels, or you have to stop for an unexpected reason, record it first: 📍 `STATUS state cancelled --note "<why>"` or `STATUS state failed --note "<why>"`.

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

Agents start with no context, so every prompt must include: the spec path, the base branch, the run directory, and (for fixes) the findings verbatim. The spec's *Domain docs* section tells each agent which brief, glossary and ADRs to read, so you don't pass those separately.

---

## Step 0: Preflight

Stop and tell the user if any check fails, unless it says otherwise.

1. **Git repo:** `git rev-parse --is-inside-work-tree` must succeed. If not, offer to run `git init` and stop.
2. **Clean tree:** `git status --porcelain -- . ":(exclude).factory"` must be empty. Factory files from earlier runs don't count. If there are changes, stop and ask the user to commit or stash them. Never stash or discard their work yourself.
3. **Base branch:** `BASE` = the current branch (`git branch --show-current`). If HEAD is detached, stop.
4. **Brief** (only with `--brief`): the file must exist inside the project and be tracked by git (`git ls-files --error-unmatch -- <path>` succeeds), so that it is on the factory branch and every agent can read it. If it doesn't exist, stop. If it isn't tracked, stop and ask the user to commit it.
5. **Keep the factory out of git:** get the exclude file with `git rev-parse --git-path info/exclude`. If it doesn't contain a `.factory/` line, append one. This file is local to the machine and never committed, so the project's `.gitignore` stays untouched.
6. **Run setup:** make `SLUG` from the request (kebab-case, at most 40 characters); with `--brief` and no request text, make it from the brief's file name instead. Set `RUN_ID` to `<YYYYMMDD-HHMM>-<SLUG>` and `RUN_DIR` to `.factory/runs/<RUN_ID>/`, and create the directory. Write the request text, without the flags, to `RUN_DIR/request.txt` with your file-writing tool, not the shell, so quotes in it are safe. With `--brief`, end that same line with ` (brief: <path>)`.
7. **Branch:** `git switch -c factory/<SLUG>`. If the branch already exists, add `-2`, `-3`, and so on.
8. **PR readiness** (skip with `--no-pr`): check that `git remote get-url origin` and `gh auth status` succeed. If either fails, warn the user and continue as if `--no-pr` were set.
9. 📍 **Start status tracking:** `STATUS init --run-dir RUN_DIR --request-file RUN_DIR/request.txt --branch factory/<SLUG> --base BASE --max-rounds N`
10. **Start the dashboard** (skip with `--no-dashboard`): `node "${CLAUDE_PLUGIN_ROOT}/scripts/dashboard.js" --detach --open`. It opens the browser on first start and reuses a dashboard already running for this project. If it fails (for example, Node is missing), say so once and carry on.

Tell the user in one line: the branch, the base and the dashboard URL.

## Step 1: Plan

📍 `STATUS stage plan running`

Launch the **Planner** with the request, the brief path (with `--brief`), and `RUN_DIR/spec.md` as the output path.

📍 `STATUS stage plan done`

Read the spec. If `--yes` is set: 📍 `STATUS stage approval skipped --note "--yes flag"`, then continue.

Otherwise: 📍 `STATUS stage approval waiting`. Show the user the summary, the acceptance criteria, the domain docs the planner found, the assumptions and the check commands, then **stop and ask for approval**. Call out every assumption marked `Conflict` or `Not in brief`: each is a decision the human hasn't made yet. Also call out a test command marked `(new)` (the change adds a test setup) or `none` (with the planner's reason), since either changes what the check gate can catch.
- If the user asks for changes: 📍 `STATUS stage plan running --note "revising the spec"`, re-run the Planner with their feedback, 📍 `STATUS stage plan done`, 📍 `STATUS stage approval waiting`, and ask again.
- When they approve: 📍 `STATUS stage approval done`. Don't continue until they do.

## Step 2: Build

📍 `STATUS stage build running`

Launch the **Developer** in build mode with the spec path. Save its report to `RUN_DIR/round-0-developer.md`.

📍 `STATUS stage build done`

## Step 3: Automated checks (the gate before review)

📍 `STATUS stage checks running`

Run every check command from the spec's *Check commands* section yourself, in order: typecheck, lint, test, build. Skip any marked `none`. Commands marked `(new)` are ones this change sets up: run them like the rest (without the marker), and a missing or broken one counts as a failure. Save the output to `RUN_DIR/round-<n>-checks.md`.

- **All pass:** 📍 `STATUS stage checks done`, then go to Step 4.
- **None defined:** 📍 `STATUS stage checks skipped --note "no check commands found"`, warn the user that the factory is relying on AI review only, then go to Step 4.
- **Any fail:** 📍 `STATUS stage checks failed --note "<command> failed"`. This counts as a failed round. Go to Step 5 with the failing command and the last ~60 lines of its output as the blocking finding. Reviewers don't run until the checks are green.

## Step 4: Review (in parallel)

Work out which reviewers apply:
- **QA / Bug Hunter** and **Security Reviewer** always apply.
- **UX Designer** and **UI Designer** apply if the spec says `Has UI: yes`, or if any changed file is a UI file (e.g. `.tsx .jsx .vue .svelte .astro .html .css .scss .sass .less .erb .hbs .njk .twig .blade.php .razor .cshtml .xaml .swift .kt .dart`, or a file under `components/`, `pages/`, `app/`, `views/`, `templates/`, `ui/`, `styles/`). Otherwise record them as `SKIPPED (no UI surface)`.

List the changed files with `git status --porcelain` (they are uncommitted at this point).

📍 `STATUS stage review running`, then for each reviewer, using the status names `qa`, `security`, `ux` and `ui`:
- 📍 `STATUS reviewer <name> running` for each one you're about to launch.
- 📍 `STATUS reviewer <name> skipped --note "no UI surface"` for each skipped one.

Launch every applicable reviewer **in a single message so they run in parallel**. Give each one: the spec path, `BASE`, the list of changed files, the check commands, and this note: "The changes are uncommitted on branch factory/<SLUG>; read them with `git diff` and `git status`." Save each reply to `RUN_DIR/round-<n>-<reviewer>.md`.

Parse the `VERDICT:` block from each reply. If a reply has no parseable verdict, treat it as FAIL and add the finding "reviewer returned no verdict"; re-run that reviewer once before counting it.

For each verdict: 📍 `STATUS reviewer <name> pass|fail --blocking <count> --nonblocking <count> --report round-<n>-<reviewer>.md`

- **Every applicable reviewer returns PASS:** 📍 `STATUS stage review done`, then go to Step 6.
- **Any reviewer returns FAIL:** 📍 `STATUS stage review failed --note "<total> blocking findings"`, then go to Step 5.

## Step 5: Fix loop

Count the rounds. If the fix-round count has reached `--max-rounds`, **escalate**: write `RUN_DIR/report.md` with every still-blocking finding and the developer's disputes, 📍 `STATUS state escalated --note "<count> blocking findings after <rounds> fix rounds"`, leave the changes uncommitted on the factory branch, show the user the summary, and stop. Ask them to either (a) give guidance and re-run, (b) take over manually, or (c) discard the branch. Never loop past the cap.

Otherwise, start the next round: 📍 `STATUS round <n>`, then 📍 `STATUS stage build running --note "fixing <count> blocking findings"`. Launch the **Developer** in fix mode with the spec path and **only the blocking findings**, copied verbatim and grouped by reviewer (or the failing check output). Save its report as `RUN_DIR/round-<n>-developer.md`, then 📍 `STATUS stage build done`.

If the developer *disputes* a finding, pass the dispute to that reviewer next round so it can withdraw or uphold the finding. A finding upheld twice goes to the human at escalation.

Then go back to **Step 3**: checks first, then **all** applicable reviewers again, since a fix in one area can break another.

## Step 6: Ship

📍 `STATUS stage ship running`

1. **Final safety sweep.** Before staging, look at `git status --porcelain`:
   - Abort and escalate (📍 `STATUS stage ship failed --note "<file> looks sensitive"` and 📍 `STATUS state escalated --note "sensitive file blocked the commit"`) if any of these would be committed: `.env*` (except `.env.example`/`.env.sample`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `*.sqlite`/`*.db` files containing data, `credentials*.json`, or files over 5 MB.
   - Make sure nothing under `.factory/` is staged.
2. **Stage explicitly.** `git add -- <each changed path>`. Never use `git add -A` or `git add .`.
3. **Commit** with a Conventional Commits message: `<type>(<scope>): <summary>`. The body summarises the change and lists the acceptance criteria. Never use `--no-verify`. If a pre-commit hook fails, treat its output as a failed check and go to Step 5.
4. With `--no-pr`: 📍 `STATUS stage ship done --note "committed locally, no PR"` and 📍 `STATUS state done --note "committed on factory/<SLUG>"`, then stop and report the branch and commit.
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

   ## Domain docs
   <the spec's Domain docs section: the brief, the glossary and the ADRs followed, or "none">

   ## Assumptions
   <from the spec>
   ```
   Then run `gh pr create --base <BASE> --head factory/<SLUG> --title "<commit subject>" --body-file RUN_DIR/pr.md`.
7. 📍 `STATUS pr <PR URL>`, 📍 `STATUS stage ship done`, 📍 `STATUS state done`. If the push or PR creation fails: 📍 `STATUS stage ship failed --note "<reason>"` and 📍 `STATUS state failed --note "<reason>"`, then tell the user.
8. **Never merge the PR.** A human reviews and merges it.

## Step 7: Report

Tell the user: the PR URL (or the branch name with `--no-pr`), the number of rounds, each reviewer's verdict, and the top non-blocking suggestions. Then switch back to `BASE` only if the user asks; otherwise stay on the factory branch.

## Rules for you, the orchestrator

- Don't edit product code yourself, even for a one-line fix. Send it to the Developer.
- Don't soften, drop or summarise reviewer findings when passing them to the Developer. Pass them verbatim.
- Don't skip a gate because "it's probably fine".
- Keep the user informed with a one-line status at each step (e.g. "Round 2: QA FAIL (1 blocking), Security PASS, UX PASS, UI skipped. Sending one fix to the developer.").
