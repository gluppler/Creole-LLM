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

## Run a bounded improvement

Start with a dry run. A comma-separated list runs independent candidates in
parallel from the same HEAD. Each agent has a separate branch and worktree.

```sh
npm run improve -- --agent codex,grok --prompt /path/to/goal.md --dry-run
```

Removing `--dry-run` starts real coding agents. It can consume model quota.
Each gets at most two attempts. Only a failed candidate receives a repair request
with bounded, redacted verifier output. An agent error, repeated patch, no runtime
change, unexpected commit or edit to an existing test, benchmark or release check
stops that candidate. Add a new regression test and its exact allowlist line if needed.
The one-shot local loop above remains available for deliberate changes to the checks.

Without measurement, a passing draft exits **2** (pending). To evaluate a candidate,
first follow [the benchmark setup](docs/BENCHMARKS.md). Adding `--measure opencode`
or another configured host checks the plugin files before starting coding agents
and runs live comparisons after offline verification.
Each full attempt uses **60 benchmark sessions per worktree**. Two attempts
can use **120 sessions**, plus any worker calls. Missing required telemetry
or a failed task stops measurement immediately.

Creole must use fewer total tokens than native, Ponytail, i-have-adhd and
Caveman in every matched run. When both sessions in a pair report valid USD
amounts, Creole must also cost less. If either amount is missing or `null`,
USD savings for that pair stay unknown. A tie or increase in a required
comparison can trigger one repair and a new comparison. Outside a dry run,
exit **0** requires every candidate to pass. Exit **1** means at least one failed.

Reports stay under each worktree's `benchmarks/results/`. Review the candidate
and [attest its measurements](docs/BENCHMARKS.md#attest-and-verify) before release.
Never expose a signing key to an agent.

## Release from main

The [workflow](.github/workflows/test.yml) runs `npm run verify` on pull requests
and pushes to `main`. Normal jobs need no model credentials. The existing Claude
CLI validator is optional and runs only when the repository variable
`CREOLE_VALIDATE_CLAUDE` is `true` on the Node 24 job.

Only a successful push to `main` can enter the release job. The repository needs
Actions permission to write contents and a trusted
[`CREOLE_BENCHMARK_PUBLIC_KEY`](docs/BENCHMARKS.md#attest-and-verify). The
preparation step verifies the signed report against the checkout before staging
a package. A missing or stale report blocks the release before any tag is created.
The one-time approval for `v2.2.5` covers only the specified push and pinned
package contents in [the release script](scripts/release.mjs). It makes no
claim about dollar savings. Only the GitHub publication step receives the
repository write token.

The most recent change to the top-level `package.json` version establishes a
stable version. For each subsequent first-parent commit, including merge commits,
the release number advances once in chronological order.

| Commit on main | Increment from `2.1.3` |
| --- | --- |
| `feat!:`, `fix(scope)!:` or a `BREAKING CHANGE:` footer | `3.0.0` |
| `feat:` or `feat(scope):` | `2.2.0` |
| Other messages | `2.1.4` |

Use the intended change type in the squash or merge subject. A push with
multiple commits can skip numbers. The [numbering code](scripts/version.mjs)
uses full history so job completion order and retries cannot change a SHA's number.
An explicit version change must update the versioned host manifests and skill
metadata together and advance past earlier reachable stable tags.

Preview a clean committed tree with `node scripts/release.mjs --dry-run`. This
builds a temporary package without checking measurements or contacting GitHub.
The [tag](https://docs.github.com/en/rest/git/refs#create-a-reference) always
points at the tested push SHA. Source files keep the version at the start of the
line. The attached `creole-llm-X.Y.Z.tgz` contains the calculated version in
`package.json`, the versioned plugins and the skill. Install that asset when the
exact release number matters.

Publication [creates a draft](https://docs.github.com/en/rest/releases/releases#create-a-release),
[uploads the package](https://docs.github.com/en/rest/releases/assets#upload-a-release-asset),
checks the SHA-256 digest and tag again, then publishes. Rerun the failed job for
an interrupted upload. It clears only an empty GitHub `starter` placeholder of
the expected name on its own draft. A matching published release is left alone. A tag pointing
elsewhere, a foreign draft or a mismatched upload stops the job for inspection.

### Publish to npm

Set up [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) once
in the settings for `creole-llm`. Choose GitHub Actions, owner `gluppler`,
repository `Creole-LLM`, workflow filename `test.yml`, and allow direct
`npm publish`. For branch protection, restrict the GitHub environment `npm`
to `main` and set the optional environment field on npm to `npm` as well.
The workflow needs neither a local npm login nor a stored npm token.

After the GitHub Release succeeds, only the npm job receives `id-token: write`.
It uses Node 24 and requires npm 11.5.1 or newer. Jobs queue by package name.
The [publisher](scripts/npm-release.mjs) downloads the GitHub tarball, checks
its SHA-256 digest, publishes it without lifecycle scripts and checks the
registry's SHA-512 integrity. A matching version is safe to rerun. A conflict,
a registry error or a new version below `latest` stops the job. If the upload
is interrupted or the registry is slow to update, rerun the failed job.
