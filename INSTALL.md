# Install

Pick your agent below. Claude Code installs from GitHub; the other routes use a
clone of this repository (`/path/to/Creole-LLM` below). The hooks run
`node`, so Node.js 22.18 or newer must be on the PATH of the agent's
non-interactive shell. Not listed? Use [any other agent](#any-other-agent).

Each section names its tier.

| Tier | Meaning |
|---|---|
| live-verified | Observed in live sessions on the named host version |
| mock-tested | Deterministic tests or a stand-in provider, no live session |
| instruction | Creole's rules load every session through the agent's own rules file, in the format the compared plugins ship; no automatic compaction, sharing or storage |

## Claude Code

**Tier: live-verified** on Claude Code 2.1.309 (the function hooks).

```sh
claude plugin marketplace add gluppler/Creole-LLM
claude plugin install creole@creole-llm
```

`claude plugin list` then shows `creole@creole-llm`. Start a new session.
To try it for one session without installing, clone the repository and run
`claude --plugin-dir /path/to/Creole-LLM`.

Uninstall:

```sh
claude plugin uninstall creole@creole-llm
claude plugin marketplace remove creole-llm
```

Creole keeps each session's record (the user's messages, redacted, and the
session graph) as `user:<session id>` entries in the plugin's file under
`~/.claude/plugins/store/`. Whether uninstalling removes that file is
unverified: with Claude Code closed, delete it by hand. See
[data left behind](#data-left-behind).

## Codex

**Tier: live-verified** on Codex CLI 0.167.0 and 0.169.0 (the command hooks), on the ten
models the test account offered: 118 of 120 lifecycle checks passed. Two failed, both at a
second compaction (GPT-6-Luna's restored graph lacked a corrected fact; GPT-6-Sol's was a
full graph two passes on instead of one delta). On Codex the hooks cannot remove history:
Codex compacts with its own summary and Creole restores the graph after it. Measured
token use: [README, Numbers](README.md#codex).

```sh
git clone https://github.com/gluppler/Creole-LLM
codex plugin marketplace add /path/to/Creole-LLM
codex plugin add creole@creole-llm
```

Start a new thread. Uninstall:

```sh
codex plugin remove creole@creole-llm
codex plugin marketplace remove creole-llm
```

Codex gives the plugin's hooks their own data folder,
`~/.codex/plugins/data/creole-creole-llm/` (under `CODEX_HOME` when set), with
one `sessions/<thread id>/` folder per thread. See [cleanup](#data-left-behind).

## Oh My Pi (omp)

**Tier: mock-tested** (deterministic tests of `extensions/creole.ts`).

```sh
git clone https://github.com/gluppler/Creole-LLM
omp plugin install /path/to/Creole-LLM
```

For one session without installing: `omp -e /path/to/Creole-LLM/extensions/creole.ts`.
`CREOLE_AUTO_COMPACT=0` stops the compactions the extension starts.
omp has no subagent events, so it gets the language, the graph and the codebase
map, not the session wiki.

Uninstall: `omp plugin uninstall creole-llm`. omp keeps the graph in memory and
the extension stores nothing of its own.

## Pi

**Tier: mock-tested.** The same extension and skills as omp, declared under `pi` in
`package.json`. Install the checkout as a pi package by pi's own instructions, and
remove it the same way.

## Cursor

**Tier: instruction.** `.cursor/rules/creole.mdc` is an always-on project rule: copy
it into your project's `.cursor/rules/`. For automatic compaction as well,
`hooks/cursor-hooks.json` is a hooks template: replace `CREOLE_DIR` with the
checkout's absolute path and merge its `hooks` entries into `~/.cursor/hooks.json`.
Uninstall: delete the rule and remove those entries.

## Windsurf, Cline, Kiro, Qoder

**Tier: instruction.** Copy the rule file into your project, or into the agent's
global rules folder:

| Agent | File |
|---|---|
| Windsurf | `.windsurf/rules/creole.md` |
| Cline | `.clinerules/creole.md` (global: `~/.cline/rules/`) |
| Kiro | `.kiro/steering/creole.md` |
| Qoder | `.qoder/rules/creole.md` |

Uninstall: delete the copied file.

## GitHub Copilot

**Tier: instruction.** Copy `.github/copilot-instructions.md` into your repository's
`.github/` (Copilot CLI: `~/.copilot/copilot-instructions.md` for every project).

## Gemini CLI and Qwen Code

**Tier: instruction.** Both read `AGENTS.md` when it is set as a context file: copy
this repository's `AGENTS.md` into your project and add it to `context.fileName` in
the agent's `settings.json`. For automatic compaction as well on Gemini CLI,
`hooks/gemini-hooks.json` is a hooks template: replace `CREOLE_DIR` with the
checkout's absolute path and merge its `hooks` object into `settings.json`.

## Kimi Code

**Tier: instruction.** `.kimi-plugin/plugin.json` puts `AGENTS.md` into the system
prompt every turn and lists the skill. Install the checkout as a Kimi plugin by
Kimi's own instructions.

## OpenCode

**Tier: mock-tested.** In [OpenCode V2](https://opencode.ai/docs/build/plugins/migrate-v1/),
set `plugins` in `opencode.json` to the directory containing the entrypoint.

```json
{ "plugins": ["/path/to/Creole-LLM/.opencode/plugins/creole"] }
```

For older V1 releases, use `{ "plugin": ["creole-llm"] }` or
`{ "plugin": ["/path/to/Creole-LLM/.opencode/plugins/creole.mjs"] }`.

Both add the language to the system prompt. V2 uses
[`ctx.skill.transform`](https://opencode.ai/docs/build/plugins/server/) to register the skill.
If the host lacks this API, copy `skills/creole/` into `.opencode/skills/`.
For the command, copy `.opencode/command/creole.md` into `.opencode/command/`.
OpenCode handles its own compaction. To uninstall, remove the entry and any copies.

## GitHub Copilot CLI

**Tier: mock-tested.** The plugin's `sessionStart` hook (`hooks/copilot-hooks.json`)
gives the agent Creole's rules at the start of every session. Copilot reads hook
output only there, so it gets no automatic compaction.

```sh
copilot plugin marketplace add gluppler/Creole-LLM
copilot plugin install creole@creole-llm
```

Uninstall: `copilot plugin uninstall creole@creole-llm`.

## Devin CLI

**Tier: instruction.**

```sh
devin plugins install gluppler/Creole-LLM
```

Uninstall: `devin plugins remove creole`.

## Grok Build

**Tier: mock-tested** for the hook command and data path. Review the plugin before
trusting it. The [Grok plugin guide](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/09-plugins.md#install-and-use-a-plugin)
supports a direct install from GitHub.

```sh
grok plugin install gluppler/Creole-LLM --trust
```

Enable it in `/plugins`. To try a local checkout, run
`grok --plugin-dir /path/to/Creole-LLM`. The hooks recognize
[`GROK_PLUGIN_ROOT` and `GROK_PLUGIN_DATA`](https://docs.grok.com/build/features/skills-plugins-marketplaces).
To uninstall, run `grok plugin uninstall creole`.

## Antigravity

**Tier: instruction.** Use `AGENTS.md` in the project root or copy
[`.agents/rules/creole.md`](.agents/rules/creole.md) to the same path in the project.
Keep the [rule frontmatter](https://antigravity.google/docs/rules/) including
`trigger: always_on`. Preserve any existing project instructions. Remove the
added rule to uninstall. This route supplies instructions only.

## Cursor plugin and Qoder plugin

**Tier: mock-tested.** `.cursor-plugin/plugin.json` and `.qoder-plugin/plugin.json`
install the skill through each host's plugin installer, pointed at this repository or
a clone of it, and run Creole's command hooks (`hooks/cursor-plugin-hooks.json`,
`hooks/qoder-hooks.json`; the host fills in its plugin root): the rules every
session, automatic compaction prompts and session records, as on Codex.

## Skills CLI

**Tier: instruction.** The [skills CLI](https://skills.sh) copies the Creole skill into
the skills folder of many agents:

```sh
npx skills add gluppler/Creole-LLM
```

Pick the agent with `--agent`, and add `--global` to install for your user instead of
the project. This installs the skill only: for the always-on rules, also add
[`AGENTS.md`](AGENTS.md) or use one of the plugins above. Uninstall:
`npx skills remove creole` (same `--agent` and `--global` flags as the install).

## Any other agent

**Tier: instruction.** Agents that read `AGENTS.md` from the project (Amp, Zed,
Jules, Goose, Junie, Factory Droid, the Codex IDE extension and others)
get Creole's rules from this repository's [`AGENTS.md`](AGENTS.md): copy it into your
project root. Agents that read skills: copy `skills/creole/` into their skills
folder. Uninstall: delete the copied file or folder.

## Update to a new release

GitHub releases use `vX.Y.Z` tags. The npm package `creole-llm` is published separately. `claude plugin list` (or your agent's list command) shows the
version you have. Start a new session after updating: a running session keeps the
rules it started with.

| Agent | Update |
|---|---|
| Claude Code | `claude plugin marketplace update creole-llm`, then `claude plugin update creole@creole-llm`, then restart Claude Code |
| Codex | `git -C /path/to/Creole-LLM pull`, then `codex plugin remove creole@creole-llm` and `codex plugin add creole@creole-llm` |
| omp, pi | `git -C /path/to/Creole-LLM pull`; omp also has `omp plugin upgrade` |
| OpenCode | `npm update creole-llm`, or pin `"creole-llm@2.0.0"` in `opencode.json`; a clone: `git pull` |
| npm | `npm install creole-llm@latest` |
| Skills CLI | `npx skills update creole` (same `--agent` and `--global` flags as the install) |
| Copilot CLI, Devin CLI, Grok Build, Cursor and Qoder plugins | uninstall and install again with the commands above; the host's own update command works too where it has one |
| Rules-file agents (Cursor, Windsurf, Cline, Kiro, Qoder, Copilot, Gemini CLI, Qwen Code, Kimi, `AGENTS.md`) | `git pull` the clone, then copy the file again over the old one |

Updating leaves session records in place; one this version cannot read is neither
restored nor overwritten, and goes after 30 days untouched.

## Data left behind

| Data | Where | Removed by uninstall |
|---|---|---|
| Session records (Claude Code) | `user:<session id>` entries in the plugin's file under `~/.claude/plugins/store/` | Unverified; delete by hand with Claude Code closed |
| Session records (command hooks including Codex, Cursor, Grok and Qoder) | `sessions/<session id>/` under `CLAUDE_PLUGIN_DATA`, then `PLUGIN_DATA`, then `GROK_PLUGIN_DATA`, else `~/.creole` (Codex: its plugin data folder above) | No. Use the cleanup command below with the agent closed |
| Copilot CLI, OpenCode, rules-file agents | Nothing: Creole only adds its rules | Nothing to remove |
| Memory-file backups from `/creole compress` | `backups/` under the agent shell's `CLAUDE_PLUGIN_DATA`, then `PLUGIN_DATA`, then `GROK_PLUGIN_DATA`, else `~/.creole` (the script prints the path) | No; Creole never removes them |
| Host transcripts and provider logs | The host's and the provider's own stores | No; outside Creole |

The `creole` command ships with the npm package. In a checkout use
`node scripts/creole-cli.mjs` in its place. Use the same data folder as the agent.
For Codex, set `PLUGIN_DATA` to the plugin data folder above if your shell lacks it.

```sh
creole status
creole clean
```

Both commands leave files in place. Close the agent and check the displayed path.
Running `creole clean --confirm` permanently deletes recognized command-hook sessions.
Backups, host stores and the capped 64 KiB diagnostic file `errors.jsonl` stay in
place. The diagnostic file contains event names, times and error categories.

A session's record is removed at a later session start once it has gone 30 days
untouched, whether the session ended normally or was killed. Credential redaction is
pattern-based and does not remove other personal data.
