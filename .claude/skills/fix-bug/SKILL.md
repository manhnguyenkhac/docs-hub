---
name: fix-bug
description: Fix a bug test-first — reproduce it, write a failing test, fix the root cause, verify and open a draft PR. Use for any defect report, regression or failing behaviour (e.g. /fix-bug 42 or /fix-bug "search ignores diacritics").
argument-hint: "<issue number or symptom>"
---

# Fix bug: $ARGUMENTS

1. **Issue.** If `$ARGUMENTS` is a number, read it with `gh issue view $ARGUMENTS`; otherwise create one: `gh issue create --title "<symptom>" --label bug --label status:doing` (skip before the repo exists, task T0.4).
2. **Branch.** From an up-to-date `main`: `git switch -c fix/<issue>-<short-slug>`.
3. **Reproduce.** Write the exact steps, expected vs actual result. Reduce to the smallest case.
4. **Failing test first.** Add a Vitest test (logic, Worker route) or a Playwright spec (user flow) that fails for the reported reason. Run it and show the failure output.
5. **Root cause.** Find why, not just where. If it is not clear after two hypotheses, hand the reproduction to the `debugger` agent.
6. **Minimal fix.** Change only what the root cause needs; no unrelated refactors.
7. **Prove it.** The new test passes, then run `/verify` (all steps).
8. **Review.** `code-reviewer`; add `security-auditor` if the bug touched access control, auth or secrets.
9. **Commit and PR.** `fix(<scope>): <what was wrong>` with `Refs #<issue>`; push the branch; `gh pr create --draft` with `Closes #<issue>`, the root cause and the evidence; set the issue label to `status:review`.
10. Report to the owner in Vietnamese: cause, fix, test that guards it.
