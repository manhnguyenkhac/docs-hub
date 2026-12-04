@AGENTS.md

## Claude Code specifics

- Reply to the owner in Vietnamese. Keep code, commits and these agent files in English.
- Shell is Git Bash (the PowerShell tool is disabled in `.claude/settings.json`): use POSIX commands and forward-slash paths.

### Task workflow

1. Read the task in `docs/PLAN.md` and the docs it touches. Start it with `/new-feature <task-id>` (or `/fix-bug` for bugs).
2. Plan first when the task spans more than 3 files, adds a dependency or changes a decision: use plan mode or the `planner` agent, and ask the owner before departing from `docs/DECISIONS.md`.
3. Implement with tests.
4. Run `/verify`; never report "done" while anything is red.
5. Review: `code-reviewer` for every change; `security-auditor` when auth, the gate, cookies, tokens, passwords, secrets, the GitHub App or access rules are touched; `ui-reviewer` for UI changes. Fix or explicitly answer each finding.
6. Commit (Conventional Commits), push the feature branch, open a draft PR, set the issue label to `status:review`.
7. Update `docs/PLAN.md` (and DECISIONS/ARCHITECTURE when they changed) in the same PR.

### Autonomy (D-33)

- Do without asking: commit after a green `/verify`, local D1 migrations, push feature branches, draft PRs, create issues and update their labels.
- Always ask first: push to `main`, deploy, remote migrations, deleting data, changing secrets, installing or removing packages. Never merge.

### Tools in this project

- Skills: `/verify`, `/new-feature <task-id>`, `/fix-bug <issue-or-symptom>`, `/db-migration <change>`.
- Subagents: `code-reviewer`, `security-auditor`, `ui-reviewer`, `debugger` (hard bugs), `planner` (large tasks).
- MCP: `context7` for current library docs (prefer it over memory), `playwright` for UI checks at 390×844, `cloudflare` for account/D1 inspection (`execute` always needs approval).
- Hooks enforce rules: a guard blocks destructive commands and secret files, edited files are formatted with Biome, and Stop runs lint + typecheck when code changed. If a hook blocks you, fix the cause or ask the owner; never work around it.
- Use subagent models `sonnet`, `haiku` or `inherit` only; never features that need usage credits (Fable, `[1m]` models, fast mode).
