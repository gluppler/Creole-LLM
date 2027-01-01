# How Creole carries a session

## What a host loads

[The skill](../skills/creole/SKILL.md) defines the language, graph format and
compression instructions. [The rules generator](../scripts/sync-rules.mjs) copies
the Language section to each instruction file with the host's frontmatter. Run
`node scripts/sync-rules.mjs` after changing it. Host installers use the existing
top-level paths. The npm `files` list selects the runtime files.

| Layer | Owner | Check |
| --- | --- | --- |
| Settings, language, trigger, graph, delta merges and grounding | [creole-graph.mjs](../lib/creole-graph.mjs) | [Transitions](../tests/transactions.test.mjs), [retention](../tests/retention-multi-compact.test.mjs) |
| Transcript reading, locks, records and project map | [creole-core.mjs](../lib/creole-core.mjs) | [Storage and hooks](../tests/creole.test.mjs), [project](../tests/project.test.mjs) |
| Command events and host response shapes | [creole-hook.mjs](../hooks/creole-hook.mjs) and [dispatch](../lib/creole-hooks.mjs) | [Fallback](../tests/failure-fallback.test.mjs), [sharing](../tests/session-wiki.test.mjs) |
| Claude function hooks and host-managed storage | [creole-module.mjs](../hooks/creole-module.mjs) | [Module fixtures](../tests/claude-module.test.mjs) |
| omp and pi | [Extension](../extensions/creole.ts) | [Extension fixtures](../tests/omp-extension.test.mjs) |
| OpenCode V1 and V2, Grok paths, Antigravity rules and Codex wiring | [OpenCode](../.opencode/plugins/creole.mjs), [hook manifests](../hooks/), [rules](../.agents/rules/creole.md) | [Contracts](../tests/multi-agent.test.mjs), [generated rules](../tests/rules.test.mjs) |
| Memory file backups and session cleanup | [Compression helper](../skills/creole/scripts/compress.mjs), [CLI](../scripts/creole-cli.mjs) | [Protected spans](../tests/compress.test.mjs), [cleanup](../tests/cli-and-charts.test.mjs) |

## One compaction

1. Session start supplies the language and optional project map. The command hooks
   store prompts locally and measure context growth from the host log when possible.
2. A threshold crossing requests a full graph on the first pass and a delta later.
   The validator checks syntax, links, constraints and available literal evidence.
   It allows one correction. Subagent deltas merge under the same session lock.
3. The module can replace history. On command hooks the host writes its own summary
   and Creole adds the graph at restore. Missing messages and replay limits can
   degrade the restore. With fallback enabled, repeated failures leave future
   compactions to the host. Instruction-only integrations never enter this path.

## What verification proves

`npm run verify` runs [offline checks](../scripts/verify.mjs) on generated text,
plugin paths and versions, host simulations and the npm package. The
[round-trip grader](../experiments/language/roundtrip.mjs) checks authored examples
and deliberately corrupted variants. It measures the grader's coverage.

[The harness](../benchmarks/run.mjs) verifies the [task hashes](../benchmarks/tasks/manifest.json),
copies a fresh fixture for each arm and runs an external oracle. A seeded order
interleaves arms in each replicate. [The report](../benchmarks/stats.mjs) pairs
each Creole run with native, plain compaction or a selected comparison plugin.
Rows must share the candidate, host, model, form, task, run and seed. The report
shows percent savings against each baseline. The [chart](../scripts/render-charts.mjs) shows
the token difference from native. Negative values favor Creole. Synthetic counters
test this path and provide no evidence of real savings.

For a deterministic example, run these commands once with an unused output name.

```sh
node benchmarks/run.mjs --agent mock --tasks all --runs 3 --seed 42 --out benchmarks/results/example.jsonl
node benchmarks/stats.mjs benchmarks/results/example.jsonl --seed 42
node scripts/render-charts.mjs benchmarks/results/example.jsonl > benchmarks/results/example.svg
```

Raw results are ignored. The harness and thesis stay outside the npm package.

## From a proposal to a release

[The local loop](../scripts/local-loop.mjs) hands one literal prompt to one CLI.
[Improvement mode](../scripts/improve.mjs) uses one worktree per candidate,
checks the allowed changes, runs verification and feeds a bounded failure
report back once. Neither mode runs in CI. A [signed comparison](BENCHMARKS.md)
binds measured runs to the candidate file contents. The
[release job](../.github/workflows/test.yml) checks this evidence and
[prepares the release](../scripts/release.mjs) before it can write a tag.
After GitHub publication, the [npm job](../scripts/npm-release.mjs) checks the
asset digest and publishes those same bytes using a short-lived identity.

See [the contributor guide](../CONTRIBUTING.md) for the commands and version policy.
