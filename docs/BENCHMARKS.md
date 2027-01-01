# What qualifies as a saving

`npm run verify` is offline. It checks the software and the grader. A separate
`npm run savings` checks the signed measurements required for a release.

Every native and Creole run must solve the same task with no hard-constraint
violations. Each pair must use the same agent, observed model, host adapter, task,
replicate and seed. Use defaults for both arms. Each arm needs its own session.
Include at least three complete replicates of **all four** tasks, numbered from
one, from the same checkout. The long task must record at least two compactions
in each session. Both conditions must hold for **every pair**.

- Creole total tokens (input including cache reads, plus output) times 20 must
  be at most native total tokens.
- Creole reported USD cost times 20 must be at most native reported USD cost.

No rounding or averaging rescues a failure. Missing charges, zero charges, mock
rows, repeated sessions, unknown models and inconsistent totals fail. A provider's
reported cost can differ from a subscription bill. This gate covers only the
measured host, model and fixtures. It cannot guarantee a future session's cost.

## Collect a comparison locally

Start with a committed candidate or a reviewed local worktree. Run the dry plan
first. Choose an installed agent and the exact model identifier its telemetry
reports. Clear inherited `CREOLE_*` overrides. For Grok set
`CREOLE_BENCH_ADAPTER=hooks` only after confirming the command hooks run. For
Codex set `CREOLE_BENCH_CODEX_HOME` to a dedicated profile with trusted
`hooks.json` for this checkout. Use only hook trust and equivalent model settings
in its optional `config.toml`. Keep credentials, other hooks and plugins out of it.
The runner uses fresh homes. Host trust tied to a path may require reconfiguration.

```sh
node benchmarks/run.mjs --agent opencode --arms native,creole --tasks all --runs 3 --seed 42 --dry-run
```

Removing `--dry-run` calls your provider. A complete comparison starts 24 sessions,
including long tasks and delegated work. It can use significant quota. Only proceed
when the host exposes model, token, cache, compaction and cost telemetry. If a
required value is unavailable, the comparison cannot qualify. Never fill gaps with
estimates. Store results under the ignored `benchmarks/results/` directory.

```sh
export CREOLE_BENCH_MODEL='provider/model'
node benchmarks/run.mjs --agent opencode --arms native,creole --tasks all --runs 3 --seed 42 --out benchmarks/results/live.jsonl
node benchmarks/stats.mjs benchmarks/results/live.jsonl --seed 42
npm run savings -- --check benchmarks/results/live.jsonl
```

Use a separate run with all three arms to study plain compaction. Keep it out of
the two-arm release report. The statistics command reports all attempted pairs.
A failed task can inform development but never passes the savings gate.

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

Review the source before running signing code. Confirm the host logs and billing
records match the collected runs. Confirm native had no Creole, the candidate loaded
the expected adapter, two parallel workers performed the delegation task and all
usage including worker calls was counted. The file oracle checks the resulting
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
