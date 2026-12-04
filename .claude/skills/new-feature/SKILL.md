---
name: new-feature
description: Implement one task from docs/PLAN.md end to end — GitHub issue, branch, plan, code with tests, /verify, reviews, docs, commit and draft PR. Use when starting any planned task (e.g. /new-feature T2.1).
argument-hint: "<task-id, e.g. T2.1>"
---

# New feature: $ARGUMENTS

1. **Read the task.** Find `$ARGUMENTS` in `docs/PLAN.md`, its "Xong khi" criterion, and the ARCHITECTURE/DECISIONS sections it relies on. If the task is marked **(bạn)**, guide the owner step by step instead of coding.
2. **Start clean.** `git switch main && git pull --ff-only`; the tree must be clean (otherwise ask the owner what to do with the changes).
3. **Issue.** `gh issue list --search "$ARGUMENTS in:title" --state open`. If none: `gh issue create --title "$ARGUMENTS <task title>" --body "<Xong khi…>" --label status:doing` (create missing `status:*` labels with `gh label create`). Before the GitHub repo exists (task T0.4), skip this step and say so.
4. **Branch and status.** `git switch -c feat/<issue>-<short-slug>`; mark the task `- [~]` with `#<issue>` in `docs/PLAN.md`.
5. **Plan.** If the task spans more than 3 files, adds a dependency, changes the schema or a recorded decision, get a plan from the `planner` agent (or plan mode) and show it to the owner before coding. New packages need the owner's approval.
6. **Implement in small steps.** Test first for logic; follow `.claude/rules/*` for the area; keep commits focused.
7. **Verify.** Run `/verify` until everything is green.
8. **Review.** Run `code-reviewer`; add `security-auditor` for auth, gate, cookies, tokens, passwords, secrets, GitHub App or access rules; add `ui-reviewer` for UI changes. Fix blocking findings, then re-run `/verify` if code changed.
9. **Docs.** Mark the task `- [x]` only when its "Xong khi" check was actually run (put the evidence in the PR); append to DECISIONS for new decisions; update ARCHITECTURE when behaviour changed.
10. **Commit.** Stage specific files, then `git commit` with a Conventional Commit message in English (e.g. `feat(hub): add page catalog API`) and `Refs #<issue>` in the body.
11. **Draft PR.** `git push -u origin <branch>`, `gh pr create --draft --title "<same as commit>" --body "Closes #<issue> …evidence…"`, then `gh issue edit <issue> --remove-label status:doing --add-label status:review`.
12. **Hand over** in Vietnamese: what changed, how it was verified, what the owner should check before marking the PR ready and merging. Never merge or deploy.
