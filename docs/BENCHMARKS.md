# What qualifies as a saving

`npm run verify` is offline. It checks the software and the grader. A separate
`npm run savings` checks the signed measurements required for a release.

Creole must use fewer total tokens than **native, Ponytail, i-have-adhd and
Caveman** in every matched run. A one-token reduction counts.
When both sessions in a pair report USD, Creole must also cost less.
A tie or increase in any required comparison fails, regardless of the average.

If either session's `cost_usd` is missing or `null`, mark USD savings for
that pair **unknown**. Skip only that cost comparison. Reported amounts must
be finite and greater than zero.

Each group uses the same checkout, agent, observed model, host adapter, task,
replicate and seed. Keep default settings and start a new session for each arm.
All five sessions must pass the same file checks with zero hard constraint
violations. Include at least three replicates per task, numbered from one.
The four tasks require at least **60 live sessions** for the signed report.
Each long session must record at least two compactions.

Total tokens count input including cache reads once, plus output. The statistics
report shows `100 * (baseline total - Creole total) / baseline total` for each
baseline over pairs reporting that metric. Positive means lower usage. The
release check compares the raw values in each pair before rounding.
A provider's reported cost can differ from a subscription bill.

Missing rows, synthetic data, reused sessions and inconsistent totals fail.
If no pair reports both amounts, the signed report can establish token
savings only. Leave USD savings unknown.

## Collect a comparison locally

Preview the order offline. The comparison plugins are opt-in. The default
three-arm benchmark still includes `plain-compact`, a Creole setting that
cannot substitute for an independent plugin.

```sh
arms=native,creole,ponytail,i-have-adhd,caveman
node benchmarks/run.mjs --agent opencode --arms "$arms" --tasks all --runs 3 --seed 42 --dry-run
```

A full live comparison starts **60 sessions**, including long tasks and
delegation. This can consume substantial quota. Check the host's telemetry
before spending. Never fill gaps with prices or model names you inferred.

Live runs need Git. Each session starts with the same fixture committed in
a fresh local repository so the agent can inspect its changes with `git diff`.
Setup runs before timing and uses no global Git configuration or hooks.

Set `CREOLE_BENCH_PLUGINS` to a directory outside the checkout containing
`ponytail/`, `i-have-adhd/` and `caveman/`. Supply reviewed, pinned versions
of the matching host integrations. Keep credentials and unrelated files out.
The runner never downloads plugins. It checks the selected entries before
calling the provider and records a content hash for each plugin. The same
plugin must keep its hash, and the three hashes must differ.

| Host | Required entry inside each plugin directory |
| --- | --- |
| OpenCode V2 | A self-contained server plugin with `index.mjs` |
| Grok | `plugin.json` naming the arm and `hooks/hooks.json` with a startup or prompt command hook. Set `CREOLE_BENCH_ADAPTER=hooks` after confirming the adapter. |
| Codex | Published runtime instructions staged as `AGENTS.md` in an isolated Codex home |
| Antigravity (`agy`) | Published runtime instructions staged as `AGENTS.md` in the task workspace |

Check the source before staging it. A repository's root `AGENTS.md` can be
a contributor guide. For a skill comparison, use the complete body of the
active `skills/<name>/SKILL.md` without its YAML header. Record the revision
and file hash for each source. Label these results as instruction-only.
They do not measure the other plugins' hooks or tools. If a plugin lacks a suitable
integration, leave the comparison pending. Do not substitute another plugin
or fabricate an entry. Codex also needs `CREOLE_BENCH_CODEX_HOME` pointing to
an isolated profile with this checkout's `hooks/codex-hooks.json` as the trusted
`hooks.json`. Its optional `config.toml` should contain only hook trust and
equivalent model settings. Host trust tied to a path may need reconfiguration.

When Codex omits the model from CLI output, the runner checks the session's
saved response records in the isolated profile. Each turn's input, cached
input, output and total must match the CLI. The responses must name one
model and have distinct IDs. Compactions need distinct window IDs. Saved
records stay local. A model name and token counts cannot establish USD cost.

Choose an installed agent and its exact reported model identifier. Clear
Creole runtime overrides. The `--measure` command stops at the first failed
comparison or invalid session.

```sh
export CREOLE_BENCH_MODEL='provider/model'
export CREOLE_BENCH_PLUGINS='/absolute/path/to/reviewed-plugins'
npm run savings -- --measure opencode benchmarks/results/live.jsonl
node benchmarks/stats.mjs benchmarks/results/live.jsonl --seed 42
npm run savings -- --check benchmarks/results/live.jsonl
```

To continue after a failed comparison, replace `--dry-run` in the preview
command with `--out benchmarks/results/tokens.jsonl`.
The statistics report covers attempted pairs, including failed tasks.
Always inspect task scores before interpreting it.

## Attest and verify

Only the designated benchmark maintainer should sign. Configure an Ed25519 key
once, outside the repository and out of agent or CI environments. On a trusted
machine the following creates a **new** key in a new private directory.

```sh
keydir=$(mktemp -d "$HOME/creole-signing.XXXXXXXX")
openssl genpkey -algorithm ED25519 -out "$keydir/private.pem"
export CREOLE_BENCHMARK_PUBLIC_KEY=$(openssl pkey -in "$keydir/private.pem" -pubout -outform DER | openssl base64 -A)
```

Retain the private key securely. Set the GitHub Actions repository variable
`CREOLE_BENCHMARK_PUBLIC_KEY` to that single-line public value. Keep write access
to the variable and release workflow restricted to trusted maintainers.

Review the source before running signing code. Match each session to its host
logs. Check reported charges against billing records. Leave unreported
amounts unknown. Confirm native had no plugin and each other session
loaded only its expected integration. Verify plugin sources, revisions
and activation in the host logs. Confirm that two parallel workers performed
the delegation task and that all worker usage was counted. The file oracle checks the resulting
deltas. A signature attests to these observations. It cannot establish them from
files alone. Do not sign if the host cannot demonstrate them.

```sh
npm run savings -- --sign benchmarks/results/live.jsonl "$keydir/private.pem"
npm run savings
```

The signer exports only the measurement fields and a signature to
`benchmarks/evidence.json`. Review and include that file with the candidate.
The identity covers file paths, executable bits and contents, including new
non-ignored files. Git metadata, ignored outputs and the report itself stay
outside the digest. Source changes require a new comparison. No key or live
report ships in the npm package.
