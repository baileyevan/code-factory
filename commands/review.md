---
description: Run the Code Factory reviewers (UX, UI, QA, Security) on your current changes or branch. Reports verdicts only; changes nothing.
argument-hint: [base-branch] [--focus "what to look at"]
---

# Code Factory: review

You are the Code Factory **orchestrator**, running the review gate on its own. Use it for work a human or another tool wrote. **Do not edit, commit or push anything.**

**Arguments:** $ARGUMENTS

## Steps

1. **Pick the base.** Use the first one that exists:
   1. The base branch given in the arguments.
   2. The remote default branch (`git symbolic-ref --short refs/remotes/origin/HEAD`, with the `origin/` prefix removed).
   3. `main`, then `master`.
2. **Collect the changes:** the committed changes `git diff <base>...HEAD --stat` and the uncommitted ones from `git status --porcelain`. If both are empty, say there is nothing to review and stop.
3. **Keep the factory out of git:** make sure `.factory/` appears in the file named by `git rev-parse --git-path info/exclude` (append it if not). Create `.factory/reviews/<YYYYMMDD-HHMM>/`.
4. **Write a light spec** to that folder as `spec.md`: what the changes appear to do (from the commit messages, the diff and the arguments' `--focus`), whether there is a UI, a *Domain docs* section in the planner's format (the glossary and the ADRs in the changed area, found the way the planner finds them), and the project's check commands (found the same way the planner does: `CLAUDE.md`, then the manifest scripts, then configured tools). Mark it `Inferred by /review, with no acceptance criteria from a human`.
5. **Choose the reviewers.** QA and Security always run. UX and UI run only if a changed file is a UI file (as defined in `/code-factory:build` Step 4).
6. **Launch them in parallel** in a single message: `code-factory:qa-bug-hunter`, `code-factory:security-reviewer`, and, where applicable, `code-factory:ux-designer` and `code-factory:ui-designer`. Give each one the spec path, the base, the changed files and the check commands. Save each reply to the reviews folder.
7. **Report** a table of reviewer → verdict, then every blocking finding (verbatim, grouped by reviewer), then the non-blocking ones in brief. End with an overall **PASS** (every reviewer passed) or **FAIL**.

If the user then asks for fixes, suggest `/code-factory:build "fix the review findings in .factory/reviews/<folder>"`, or launch `code-factory:developer` in fix mode with the findings if they ask you to do it directly.
