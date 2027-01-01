import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '..');
export const env = { GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' };
for (const key of ['PATH', 'HOME', 'TMPDIR', 'USER', 'LANG']) {
  if (process.env[key]) env[key] = process.env[key];
}

export function agentEnv(agent) {
  const secrets = { codex: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_HOME'], grok: ['XAI_API_KEY'],
    agy: ['GEMINI_API_KEY'], opencode: ['OPENCODE_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'] };
  const selected = { ...env };
  for (const key of ['XDG_CONFIG_HOME', ...(secrets[agent] ?? [])]) {
    if (process.env[key]) selected[key] = process.env[key];
  }
  return selected;
}

export function executable(name) {
  const dirs = name.includes('/') ? [root] : (env.PATH ?? '').split(delimiter);
  for (const dir of dirs) {
    const path = resolve(dir, name);
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {}
  }
}

export function diffStat(cwd, base) {
  // Include untracked files without changing the agent's index.
  const dir = mkdtempSync(join(tmpdir(), 'creole-index-'));
  const options = { cwd, env: { ...env, GIT_INDEX_FILE: join(dir, 'index') }, stdio: 'inherit' };
  try {
    execFileSync('git', ['read-tree', 'HEAD'], options);
    execFileSync('git', ['add', '-N', '.'], options);
    execFileSync('git', ['--no-pager', 'diff', '--stat', base], options);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(binary, args, options) {
  const result = spawnSync(binary, args, options);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(binary, 'failed:', result.signal ?? result.status);
    process.exitCode ||= result.status || 1;
  }
}

export function plan(args) {
  const agents = JSON.parse(readFileSync(join(import.meta.dirname, 'local-loop.agents.json'), 'utf8'));
  const command = agents?.[args.agent];
  if (!Array.isArray(command) || !command.every(s => typeof s === 'string' && !s.includes('\0')) ||
      !command[0]?.trim() || command[0] === '{prompt}' || command.filter(s => s === '{prompt}').length !== 1)
    throw new Error('Missing or invalid agent entry: ' + args.agent);
  const prompt = readFileSync(args.prompt, 'utf8');
  if (!prompt.trim() || prompt.includes('\0')) throw new Error('Invalid prompt: ' + args.prompt);
  const id = randomUUID();
  const cwd = join(tmpdir(), 'creole-loop-' + id);
  const branch = 'local-loop/' + id;
  console.log('Worktree:', cwd);
  console.log('Branch:', branch);
  console.log('Agent:', JSON.stringify(command));
  console.log('Verify: npm run verify');
  const [name, ...argv] = command;
  const binary = executable(name);
  if (!binary && !args['dry-run']) throw new Error('Missing executable: ' + name);
  if (!binary) console.error('Missing executable:', name);
  return { agent: args.agent, cwd, branch, binary, prompt, argv: text => argv.map(s => s === '{prompt}' ? text : s) };
}

export function openWorktree({ cwd, branch }) {
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, env, encoding: 'utf8' }).trim();
  execFileSync('git', ['worktree', 'add', '-b', branch, cwd, base], { cwd: root, env, stdio: 'inherit' });
  return base;
}

function main() {
  if (process.env.CI !== undefined) throw new Error('Refusing to run local-loop in CI');
  const { values: args } = parseArgs({ options: {
    agent: { type: 'string' }, prompt: { type: 'string' }, 'dry-run': { type: 'boolean' },
  } });
  if (!args.agent || !args.prompt) throw new Error('Expected --agent NAME --prompt FILE [--dry-run]');
  const job = plan(args);
  if (args['dry-run']) return;
  const base = openWorktree(job);
  const options = { cwd: job.cwd, env, stdio: 'inherit' };
  try {
    run(job.binary, job.argv(job.prompt), { ...options, env: agentEnv(args.agent) });
    run('npm', ['run', 'verify'], options);
  } finally {
    diffStat(job.cwd, base);
  }
}

if (import.meta.main) try {
  main();
} catch (error) {
  console.error(error.status ? 'Command exited with status ' + error.status : error.message);
  process.exitCode = error.status || 1;
}
