# Code Factory

A Claude Code plugin that runs a small software team of agents on any project. A planner writes the spec, a developer builds it, and four reviewers (UX, UI, QA and Security) must **all pass** the work before it's pushed to GitHub as a pull request for you to review.

It works with any stack: the agents detect the language, framework and check commands from the project itself.

## The team

| Agent | Job | Edits code? |
|---|---|---|
| `planner` | Turns the request into a spec: acceptance criteria, plan, tests and check commands | No |
| `developer` | Implements the spec with tests; fixes what reviewers send back | **Yes (the only one)** |
| `ux-designer` | Flows, loading, empty and error states, forms, accessibility (WCAG 2.2 AA), copy | No |
| `ui-designer` | Design-system consistency, layout, typography, contrast, responsiveness | No |
| `qa-bug-hunter` | Runs the checks, verifies every acceptance criterion, hunts for logic bugs and silent failures | No |
| `security-reviewer` | Secrets, injection, auth and access control, XSS, SSRF, crypto, dependencies | No |

UX and UI reviews are skipped automatically when a change has no user-facing surface.

## The pipeline

```
/code-factory:build "add password reset by email"

  1. Plan       planner writes the spec; you approve it
  2. Build      developer implements it on branch factory/<slug>
  3. Checks     typecheck, lint, tests and build must pass
  4. Review     QA, Security, UX and UI review in parallel; each returns PASS or FAIL
  5. Fix        any FAIL goes back to the developer, then steps 3–4 repeat (max 3 rounds, then it asks you)
  6. Ship       commit, push, open a PR with every verdict in the description
  7. You        review and merge the PR (the factory never merges)
```

## Install

In Claude Code, from any project:

```
/plugin marketplace add baileyevan/code-factory
/plugin install code-factory@code-factory
```

That's it. Nothing is copied into your project, so there's nothing to git-ignore. To update later:

```
/plugin marketplace update code-factory
```

## Use

```
/code-factory:build "add a dark mode toggle to the settings page"
/code-factory:build "add rate limiting to the login endpoint" --yes
/code-factory:build "refactor the invoice export to stream CSV" --no-pr --max-rounds 2

/code-factory:review              # review your current branch/changes, no edits
/code-factory:review main --focus "the new checkout flow"
```

| Flag | Effect |
|---|---|
| `--yes` | Skip the spec-approval pause |
| `--no-pr` | Commit on the factory branch locally; don't push |
| `--max-rounds N` | Fix rounds before escalating to you (default 3, maximum 5) |

You can also call any agent directly, e.g. ask Claude to "use the code-factory:security-reviewer agent on my changes".

## Requirements

- [Claude Code](https://claude.com/claude-code)
- `git`
- [GitHub CLI](https://cli.github.com/) (`gh`), logged in with `gh auth login`, for opening PRs. Without it, the factory still builds and commits locally.

## What stays out of your repo

- The plugin itself lives in Claude Code's plugin folder, not in your project.
- Run artifacts (specs, review reports) go to `.factory/` in the project. The factory adds `.factory/` to `.git/info/exclude`, which is git's local-only ignore file, so they're never committed and your `.gitignore` is never changed.
- When shipping, the orchestrator stages files one by one (never `git add -A`) and refuses to commit `.env` files, keys or credentials.

## Tuning for a project

The agents follow your project's `CLAUDE.md` / `AGENTS.md`. To pin the check commands, or to add rules every agent should follow, put them there. For example:

```markdown
## Checks
- test: `pnpm test`
- lint: `pnpm lint`
- typecheck: `pnpm tsc --noEmit`
```

## License

MIT
