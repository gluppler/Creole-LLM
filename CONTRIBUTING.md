# Contributing

Creole's behavior lives in one file, the canonical skill
[`skills/creole/SKILL.md`](skills/creole/SKILL.md). This guide points at it and
at the code. `AGENTS.md` and each agent's rules file hold the skill's Language
section, written by `node scripts/sync-rules.mjs`; never edit them by hand.

## Use Creole in a project

Read `skills/creole/SKILL.md` and follow its Language section for the whole
session. Without a Creole plugin in the host that is all Creole can do: nothing
compacts the conversation, shares the session graph with subagents or stores it
([INSTALL.md](INSTALL.md#any-other-agent)).

## Work on this repository

1. Start with the [architecture map](docs/ARCHITECTURE.md), [README](README.md) and [install guide](INSTALL.md).
2. Keep evidence separate from claims: a passing deterministic test is not a
   live-host or benchmark result. Run the checks below before proposing a change.
3. To change behavior, change the skill first; the adapters stay thin.

| Area | Location |
|---|---|
| Canonical skill | `skills/creole/SKILL.md` |
| Graph, replay, language and session-wiki helpers | `lib/creole-graph.mjs` |
| Storage, logs and command-hook dispatch | `lib/creole-core.mjs`, `lib/creole-hooks.mjs`, `hooks/creole-hook.mjs` |
| Claude Code | `.claude-plugin/`, `hooks/creole-module.mjs` (function hooks), `hooks/hooks.json` (command-hook fallback) |
| Codex | `.codex-plugin/`, `.agents/plugins/`, `hooks/codex-hooks.json` |
| Cursor, Qoder | `.cursor-plugin/`, `.qoder-plugin/`, `hooks/cursor-plugin-hooks.json`, `hooks/qoder-hooks.json` |
| GitHub Copilot CLI | `.github/plugin/`, `hooks/copilot-hooks.json` |
| omp and pi | `package.json`, `extensions/creole.ts` |
| OpenCode | `.opencode/plugins/creole.mjs`, `.opencode/command/creole.md` |
| Devin, Grok Build, Kimi Code | `.devin-plugin/`, `.grok-plugin/` and `plugin.json`, `.kimi-plugin/` |
| Rules for other agents | `AGENTS.md`, `.agents/rules/`, `.clinerules/`, `.cursor/rules/`, `.github/copilot-instructions.md`, `.kiro/`, `.qoder/rules/`, `.windsurf/`; written by `scripts/sync-rules.mjs` |
| Hook templates for a manual setup | `hooks/cursor-hooks.json`, `hooks/gemini-hooks.json` |
| Tests | `tests/`; language fixtures in `experiments/language/` |
| Thesis material | `thesis/` |

Run `npm run verify` on Node 22.18 or later. CI checks Node 22, 24 and 26.
After editing the skill's Language section, run `node scripts/sync-rules.mjs`.
The offline checks include `npm pack --dry-run` and reject local results or thesis files.

## Try one change locally

```sh
node scripts/local-loop.mjs --agent codex --prompt /path/to/prompt.md --dry-run
```

Use `codex`, `opencode`, `grok` or `agy`. Review
[the command arguments](scripts/local-loop.agents.json) and the prompt first.
Removing `--dry-run` invokes a real agent and can spend your quota. OpenCode's
`--auto` and Grok's `--always-approve` can approve tool actions automatically.
A worktree isolates changes to tracked files. It shares Git metadata and cannot
contain a hostile prompt. Use a trusted prompt in a disposable environment.

A real run starts from the committed HEAD on a new branch. Inspect the printed
worktree, diff and verification report. A successful agent exit alone does not
show that a requested file was written. The driver leaves the worktree for review
and never pushes, opens pull requests, merges or publishes. It refuses to run in CI.
