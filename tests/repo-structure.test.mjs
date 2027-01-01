import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'creole-local-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'repo');
  const script = 'scripts/local-loop.mjs';
  const config = 'scripts/local-loop.agents.json';
  for (const file of [script, config]) cpSync(new URL('../' + file, import.meta.url), join(cwd, file));
  const env = { HOME: home, TMPDIR: home, PATH: home + delimiter + process.env.PATH };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.org');
  const prompt = 'two words\n"quoted" $(exit 8) ; $HOME \n';
  writeFileSync(join(cwd, 'prompt'), prompt);
  git('add', '.');
  git('commit', '-qm', 'base');
  const loop = (agent, ...args) => spawnSync(process.execPath, [script, '--agent', agent, '--prompt', 'prompt', ...args],
    { cwd, env, encoding: 'utf8' });
  return { home, cwd, env, git, loop, prompt, config: join(cwd, config) };
}

test('local loop refuses CI first and checks commands before creating branches', t => {
  const { home, env, git, loop, config } = fixture(t);
  env.CI = '';
  const refused = loop('missing', '--dry-run');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Refusing.*CI/);
  delete env.CI;
  const missing = join(home, 'missing-tool');
  writeFileSync(config, JSON.stringify({ fake: [missing, '{prompt}'], broken: ['node'] }));
  for (const args of [[], ['--dry-run']]) {
    for (const name of ['unknown', 'broken']) {
      const result = loop(name, ...args);
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes(name));
    }
    const result = loop('fake', ...args);
    assert.equal(result.status, args.length ? 0 : 1);
    assert.match(result.stderr, /missing-tool/);
    assert.match(result.stdout, /Worktree: .+\nBranch: .+\nAgent: .*missing-tool.*\nVerify: npm run verify/);
  }
  assert.equal(git('branch', '--list'), '* main');
});

test('one literal prompt, verify and diff stay in a new worktree even on failure', t => {
  const { home, cwd, git, loop, config, prompt } = fixture(t);
  const base = git('rev-parse', 'HEAD');
  const agent = join(home, 'fake');
  writeFileSync(config, JSON.stringify({ fake: [agent, '-p', '{prompt}', '--end'] }));
  for (const [agentCode, verifyCode] of [[0, 0], [0, 7], [9, 0]]) {
    writeFileSync(agent, `#!/usr/bin/env node
      const { writeFileSync } = require('node:fs');
      const { execFileSync } = require('node:child_process');
      writeFileSync('prompt', 'committed');
      execFileSync('git', ['commit', '-qam', 'agent']);
      writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));
      process.exit(${agentCode});
    `, { mode: 0o755 });
    writeFileSync(join(home, 'npm'), `#!/usr/bin/env node
      console.log('report', ...process.argv.slice(2));
      process.exit(${verifyCode});
    `, { mode: 0o755 });
    const result = loop('fake');
    assert.equal(result.status, agentCode || verifyCode, result.stderr);
    assert.match(result.stdout, /report run verify/);
    assert.match(result.stdout, /prompt +\|/);
    assert.match(result.stdout, /args\.json +\|/);
    const tree = /^Worktree: (.+)$/m.exec(result.stdout)[1];
    assert.deepEqual(JSON.parse(readFileSync(join(tree, 'args.json'))), ['-p', prompt, '--end']);
    assert.equal(git('-C', tree, 'rev-parse', 'HEAD^'), base);
    assert.equal(git('branch', '--show-current'), 'main');
    assert.equal(git('rev-parse', 'HEAD'), base);
    assert.equal(readFileSync(join(cwd, 'prompt'), 'utf8'), prompt);
  }
});

test('npm tarball includes both OpenCode entrypoints and the CLI, excludes thesis and benchmarks', () => {
  const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--offline', '--json'], { encoding: 'utf8' }));
  const [pkg] = Object.values(packed); // npm 12 keys packages by name, earlier versions return an array
  const paths = pkg.files.map(f => f.path);
  assert.equal(pkg.name, 'creole-llm');
  assert.deepEqual(paths.filter(path => /^(?:thesis|benchmarks|tests|\.github\/workflows)\//.test(path)), []);
  for (const file of ['.opencode/plugins/creole.mjs', '.opencode/plugins/creole/index.mjs', 'scripts/creole-cli.mjs',
    'skills/creole/SKILL.md', 'lib/creole-core.mjs', 'lib/creole-graph.mjs', 'hooks/creole-hook.mjs']) {
    assert.ok(paths.includes(file), 'Missing from package: ' + file);
  }
});
