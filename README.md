# Code Factory

A Claude Code plugin that runs a small software team of agents on any project. A planner writes the spec, a developer builds it, and four reviewers (UX, UI, QA and Security) must **all pass** the work before it's pushed to GitHub as a pull request for you to review.

It works with any stack: the agents detect the language, framework and check commands from the project itself.

## The team

| Agent | Job | Edits code? | Model |
|---|---|---|---|
| `planner` | Turns the request into a spec: acceptance criteria, plan, tests and check commands | No | Opus, high effort |
| `developer` | Implements the spec with tests; fixes what reviewers send back | **Yes (the only one)** | Sonnet, high effort |
| `ux-designer` | Flows, loading, empty and error states, forms, accessibility (WCAG 2.2 AA), copy | No | Sonnet, medium effort |
| `ui-designer` | Design-system consistency, layout, typography, contrast, responsiveness | No | Sonnet, medium effort |
| `qa-bug-hunter` | Runs the checks, verifies every acceptance criterion, hunts for logic bugs and silent failures | No | Sonnet, high effort |
| `security-reviewer` | Secrets, injection, auth and access control, XSS, SSRF, crypto, dependencies | No | Opus, high effort |

UX and UI reviews are skipped automatically when a change has no user-facing surface.

### Why these models

Each agent sets `model` and `effort` in its frontmatter (`agents/*.md`), so a run doesn't use Opus for everything.

- **Opus** where a mistake is expensive and the agent runs rarely: the **planner** runs once and every later step builds on its spec; the **security reviewer** has to catch problems no other check will.
- **Sonnet** for the agents that run every round: the **developer** (the biggest token spend, and it runs again for each fix round), **QA** (works against concrete acceptance criteria and real test output) and the **UX/UI** reviewers (checklist-style reviews, so medium effort).

The `/build` orchestrator itself runs on whatever model your session uses. To change an agent's model, edit its `model:` line (`opus`, `sonnet`, `haiku` or `inherit`).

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
/code-factory:build --brief docs/briefs/password-reset.md

/code-factory:dashboard           # open the live progress dashboard
/code-factory:review              # review your current branch/changes, no edits
/code-factory:review main --focus "the new checkout flow"
```

| Flag | Effect |
|---|---|
| `--brief <path>` | Build from a brief already agreed with you (see below). The file must be committed |
| `--yes` | Skip the spec-approval pause |
| `--no-pr` | Commit on the factory branch locally; don't push |
| `--max-rounds N` | Fix rounds before escalating to you (default 3, maximum 5) |
| `--no-dashboard` | Don't open the progress dashboard |

## Working from a brief and domain docs

Every agent reads the project's domain docs where they exist, and the spec lists which ones apply under *Domain docs*:

- `GLOSSARY.md` (or `GLOSSARY-MAP.md` for several contexts): the project's terms. The spec and the code use them.
- `docs/adr/`: architecture decisions. The planner plans within them, the developer follows them, and QA and Security fail a change that breaks one without the spec saying so.
- A brief, passed with `--brief`: requirements you have already agreed. Every requirement in it becomes an acceptance criterion, and the planner adds nothing it doesn't ask for.

This pairs with an interview skill such as `/grill-with-docs`, which writes the glossary and ADRs as you answer:

1. `/grill-with-docs <your idea>` and answer until nothing is left open.
2. Ask Claude to write what you agreed to a brief, e.g. `docs/briefs/password-reset.md`.
3. Commit the glossary, the ADRs and the brief. The factory needs a clean tree, and this puts them on its branch.
4. `/code-factory:build --brief docs/briefs/password-reset.md`
5. Check the spec's *Assumptions* before approving. `Not in brief` marks something the interview missed; `Conflict` marks a brief that disagrees with an ADR.

## Dashboard

`/code-factory:build` opens a local dashboard in your browser that shows where every run is, live:

- **Pipeline track:** Plan → Your approval → Build/Fix → Checks → Review → Pull request, with each step's status and how long it has taken.
- **Reviewer cards:** QA, Security, UX and UI, with PASS/FAIL, blocking counts, last round's verdict, and a link to the full report.
- **Status banner:** says in plain words what's happening, for example *Planning*, *Waiting for you: approve the spec*, *Fixing: round 2 of 3* or *In review: 2 of 4 reviewers have finished*.
- **Stuck detection:** a plugin hook records a heartbeat on every tool call, including calls inside the agents. If a running factory goes 10 minutes without any activity, the run is flagged **Possibly stuck**, with the last thing it did. A step that runs much longer than usual is flagged too. A run that hits the fix-round cap shows **Needs you**.
- **Activity log and run files:** every event with timestamps, plus the spec and every review report, readable in the page.

Open it any time with `/code-factory:dashboard`, or stop it with `/code-factory:dashboard --stop`. It needs Node.js 18 or newer. It listens on `127.0.0.1` only, refuses requests addressed to any other host name, is read-only, and shuts itself down after an hour with no open tab.

The heartbeat hook runs on every tool call in every project where the plugin is installed. Outside an active factory run it exits immediately and does nothing, at a cost of roughly 50–100 ms per tool call (mostly Node starting up).

You can also call any agent directly, e.g. ask Claude to "use the code-factory:security-reviewer agent on my changes".

## Requirements

- [Claude Code](https://claude.com/claude-code)
- `git`
- [Node.js](https://nodejs.org) 18+ for the dashboard and status tracking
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

## Testing the plugin

The factory's own scripts (status CLI, heartbeat hook, dashboard server) and agent definitions have tests, using Node's built-in test runner (Node 22+) and no dependencies. CI runs them on Linux, Windows and macOS for every pull request:

```powershell
npm test
```

## License

MIT
