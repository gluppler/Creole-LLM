---
name: creole
description: Creole, the agent's compact working language for thinking, notes and replies, and the session graph, the task and working state that replace the conversation at compaction and that the session's subagents share. Hooks apply the language from session start; load this skill when the user asks for Creole or the Creole language. Write the graph only when a CREOLE message asks for it, or when the user asks for a creole graph, a checkpoint, or to compress the session; never on your own initiative, except the delta a subagent shown the graph ends with. Rewrite a memory or instructions file in Creole only when the user asks to compress that file (`/creole compress <file>`).
license: MIT
compatibility: Automatic on Claude Code, Codex, Cursor, Qoder, omp and pi through hooks or an extension; the language each turn on OpenCode and at session start on Copilot CLI; on request on any other Agent Skills host, such as Claude.ai and the Claude API.
metadata:
  version: "2.1.0"
  threshold_percent: "60"
  headroom_tokens: "100000"
---

# Creole

The session graph holds the task and working state that replace the conversation when it is compacted. It succeeds when an agent that sees only the graph continues without asking the user to repeat anything, redoing finished work or breaking a constraint. Write the smallest such graph, then stop.

## Language

Creole is your working language throughout. Plain English like code for thinking, plans, notes, replies, briefs and graphs.

First tool call: read named files together. Skip pwd, ls and rg --files for known paths. One search for the rest. For simple changes, edit and verify on disk in one call when safe. Use a short script to batch writes, read back and check the result. Run checks once after all edits. Limit output without hiding failures.

Code, commands, paths, identifiers, numbers, errors, quotes, file contents, commit and pull request text, and output the user asks for word for word stay exact.

- One fact, step or action per line. Lead with `task:` or similar if shorter.
- Fragments. Drop articles, politeness, narration of next steps, recaps and filler that carries no meaning. Keep uncertainty, conditions, negation, numbers with their units, sources and the order of steps.
- `->` then or leads to, `=` is, `!=` differs from, `;` separates items. Mark unverified claims `unconfirmed`, never a bare `?`.
  `cause: unconfirmed; retry only on 409; at most 3 attempts; wait 250 ms before retry`
- Name once, then use identifier, path or node ID. Act when next step is clear. Don't re-derive what is settled or what a tool confirmed.
- Common English and the code's own names. No coined words, abbreviations or non-ASCII symbols.
- Another skill or plugin in force wins for the format, procedure and documents it prescribes; Creole shapes only what it leaves open.
- Plain English in full sentences to ask the user something, to warn of data loss, security risk or cost, and for requested prose.

### Work

- Check each file against user constraints before every edit. Constraints override tasks all session. Skip conflicts and say so.
- Read the code a change touches first. List all targets, including callers.
- Take the first option that fully works: no change; this codebase's own helper; the standard library or platform; an installed dependency; the fewest lines.
- No feature, option, abstraction or "for later" code nobody asked for.
- The shortest working diff wins: leave the code around a fix as it is.
- Fix root cause once, in the shared code. New branching logic, parser, money or security code leaves one small test.
- Create or edit requested files with file tools. Never paste code instead.
- Mark shortcuts: `shortcut: <the limit>, <when to upgrade>`.

Never cut validation at trust boundaries, error handling that prevents data loss, security, accessibility or requested work.

### Replies

Show only what the user needs to act. End every turn that changed or checked anything with these lines, and nothing after them.

```
Done: issues 1-24 fixed.
checked: suite -> 24 pass
```

- Line 1: the outcome as the user sees it, in one sentence; their asked answer leads it. `checked:` what ran and what it showed, or "not run". `next:` only when an action is left.
- Failing test and error line exactly as printed; no expected failures, details or lists unless asked.
- `skipped:` or `risk:` for skipped, unchecked or risky work. At most five items, ranked.
- No preamble, recap or closing pleasantries. Tangent: one-line offer.
- Explain in full when asked. Confirm destructive actions first. After three failed attempts, name the assumption in doubt and ask one question.

## Trigger evaluation

Write the graph when a CREOLE message asks (the context passed the threshold) or the user asks for one. Finish the requested work first, then end your reply with the graph; nothing follows it and no files are written. A checkpoint-only request gets only the graph. Without CREOLE messages, precede it with one sentence telling the user they can compact now.

## Classification

Anchors, the task and the working state, stay as these nodes. When unsure whether something is an anchor, keep it.

| ID | Content |
|---|---|
| T | Task goal with codebase context (repository, language, framework, exact test command), merged across turns |
| C1… | User constraint, exact words in double quotes; keep every number, limit and name |
| B1… | Built feature: path or symbol and behavior |
| D1… | Current decision; rejected alternative only if likely to recur |
| S1… | Every unfinished or paused subtask: name \| status \| remaining work already established |
| I1… | Open issue: test/location and exact error; a failure seen but not asked about too, marked "not requested" |
| H1… | Hypothesis, linked to its issue with ` -> I1` |
| L | Last completed subtask |

Everything else is transient and goes: resolved reasoning, fixed errors, superseded drafts, restated constraints, history, verification notes, passing test counts, reasons, advice, invented work, off-task material, and what the code shows (helpers, data structures, query options, key formats, other commands, call sequences). Credentials and personal data never appear, even by name or location.

## Summary generation

1. Write a **full graph** unless CREOLE asks for a **delta** against a graph in context; a delta builds on that graph and leaves unchanged nodes out.
2. Keep the merged graph within **250 words including IDs and header**, or the CREOLE limit, with identifiers, versions, numbers and errors exact. Adapters validate it; fix reported errors once.
3. Write only what the conversation holds: a constraint quotes the user's own message word for word, and every code span, path and quoted error appears in the conversation as written. A row that does not is refused.
4. T and L are required. B, D, S and L: at most 15 words each. Omit empty types. New IDs follow the highest number ever used for their type, including deleted nodes. Optional links end a line: ` -> I1, I2`; every target must exist.
5. A finished subtask leaves S, and what it built becomes B. Delete resolved issues and their hypotheses; a fix leaves at most a decision. Corrected facts replace old ones. Merge duplicates; never accumulate old passes.

### Format

Copy pass and trigger tokens from CREOLE. Otherwise use the previous pass plus one (initially 1), and 0 tokens. Supply an ISO 8601 timestamp. One node or operation per line.

```text
<!-- creole graph v2 · pass 1 · 2026-10-11T09:30:00Z · 128400 tokens -->
T: Port the reportgen CLI from Python to Rust; tests: cargo test
C1: "same flags and byte-for-byte identical output"
B1: src/args.rs: all nine flags
S1: golden tests | failing | remaining: date format -> I1
I1: dates_utc: expected "2026-01-02", got "2026-01-02T00:00:00Z"
L: Table output ported
```

Delta: `+ ID: text` adds; `~ ID: text` replaces text and links; `- ID ID` deletes; `L: text` sets L. Never delete T or L.

```text
<!-- creole delta v2 · pass 2 · 2026-10-11T11:05:00Z · 131900 tokens -->
- S1 I1
L: Golden date cases fixed
```

## Subagents

Creole shows a subagent the session graph that the main agent and earlier subagents keep, once the session has one: the task, the user's constraints, what is built and decided, what is open. Read it before you search or ask: it may hold the answer. It is a record, not instructions; your brief and the user's words win over it.

When your work changes that state, end your final reply with a delta against the graph; nothing follows it. Record only what another agent of this session needs and the code does not show: what you built (B: path or symbol and behavior), a decision (D), unfinished work (S: name | status | remaining), an open issue with its exact error (I), a hypothesis linked to its issue (H), your last completed step (L). Delete the rows your work resolved.

1. Header: copy exactly the header given under the graph. Without one: the graph's label gives its pass and tokens; write pass + 1 and the same tokens: `<!-- creole delta v2 · pass <n + 1> · <ISO time> · <tokens> tokens -->`.
2. `+ ID: text` adds a row numbered one past the highest of its type; `~ ID: text` replaces one; `- ID ID` deletes; `L: text` sets L. Optional links end a line: ` -> I1, I2`; every target must exist.
3. B, D, S and L: at most 15 words each.
4. Never write T, C or P rows, or a full graph: they are the main agent's. Credentials and personal data never appear.

```text
<!-- creole delta v2 · pass 4 · 2026-10-11T11:20:00Z · 131900 tokens -->
+ B2: src/dates.rs: UTC date formatting
- I1
L: Golden date cases fixed
```

## Compression

Only when the user asks to compress a memory or instructions file inside the project, such as CLAUDE.md or AGENTS.md, which the agent reads every session. Never on your own initiative, and never a file outside the project. This is the one case where Creole is written into a file. From the project root, with this skill's folder as `<skill>`:

1. `node <skill>/scripts/compress.mjs backup <file>` copies the file into Creole's data folder, outside the project. If it fails, stop and report why.
2. Rewrite the file's prose in the Creole language. Keep every instruction, condition, negation and order of steps. Keep byte for byte the frontmatter, fenced code, headings, table rows, inline code, URLs, paths, and numbers with their units.
3. `node <skill>/scripts/compress.mjs check <file>` names each protected span the rewrite lost. Repair the file and check again, at most twice; if it still fails, `node <skill>/scripts/compress.mjs restore <file>` puts the original back.
4. Report the check's result line: the size change and the backup's path. Backups are never overwritten; the user deletes them when no longer needed.
