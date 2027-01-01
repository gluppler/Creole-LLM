// Entry point for every Creole command hook (UserPromptSubmit, PostToolUse, Stop, PreCompact, SessionStart,
// SessionEnd).
// Must never block or break a session: any failure exits 0 with no output.

import { readFileSync } from 'node:fs';
import { handle, hookError } from '../lib/creole-hooks.mjs';

try {
  // Only the Codex manifest passes this argument. A parent editor can leave its own hook flags set.
  if (process.argv[1] === 'codex') {
    for (const key of ['CREOLE_MODULE', 'COPILOT_PLUGIN_DATA', 'CURSOR_VERSION', 'CLAUDE_PLUGIN_DATA', 'GROK_PLUGIN_DATA',
      'CLAUDE_PLUGIN_OPTION_THRESHOLD_PERCENT', 'CLAUDE_PLUGIN_OPTION_HEADROOM_TOKENS', 'CLAUDE_PLUGIN_OPTION_CONTEXT_WINDOW_TOKENS'])
      delete process.env[key];
  }
  const output = handle(JSON.parse(readFileSync(0, 'utf8')), process.env);
  // PreCompact's stdout is plain text (the summarizer's extra instructions); the rest is JSON.
  if (output) process.stdout.write(typeof output === 'string' ? output : JSON.stringify(output));
} catch (error) {
  hookError(process.env, 'unknown', error);
}
