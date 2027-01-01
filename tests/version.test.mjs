import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { releaseVersion, setVersion } from '../scripts/version.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'creole-version-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('release numbers follow first-parent messages since the last package version change', t => {
  const root = fixture(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root });
  const commit = message => git('commit', '--allow-empty', '-qm', message);
  function pkg(data) {
    writeFileSync(join(root, 'package.json'), JSON.stringify(data));
    git('add', 'package.json');
    commit('feat: edit package');
  }
  git('init', '-qb', 'main');
  pkg({ version: '1.0.0' });
  pkg({ version: '2.1.3' });
  assert.equal(releaseVersion(root), '2.1.3');
  pkg({ version: '2.1.3', nested: { version: '3.0.0' } });
  commit('fix: typo');
  git('tag', 'v9.0.0');
  assert.equal(releaseVersion(root), '2.2.1');
  git('checkout', '-qb', 'topic');
  commit('feat!: side branch');
  git('checkout', '-q', 'main');
  git('merge', '--no-ff', '-qm', 'feat(cli): merge topic', 'topic');
  assert.equal(releaseVersion(root), '2.3.0');
  commit('fix(cli)!: remove flag');
  commit('docs: usage\n\nBREAKING CHANGE: change default');
  assert.equal(releaseVersion(root), '4.0.0');
  writeFileSync(join(root, '.git/shallow'), git('rev-parse', 'HEAD'));
  assert.throws(() => releaseVersion(root), /shallow/);
});

test('stage package, versioned plugins and skill metadata together', t => {
  const root = fixture(t);
  const files = ['package.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.cursor-plugin/plugin.json',
    '.devin-plugin/plugin.json', '.github/plugin/plugin.json', '.qoder-plugin/plugin.json'];
  const skill = 'skills/creole/SKILL.md';
  for (const file of [...files, skill, 'plugin.json']) cpSync(new URL('../' + file, import.meta.url), join(root, file));
  const read = file => readFileSync(join(root, file), 'utf8');
  const original = read('plugin.json');
  setVersion(root, '3.1.4');
  for (const file of files) assert.equal(JSON.parse(read(file)).version, '3.1.4', file);
  assert.match(read(skill), /^  version: "3\.1\.4"$/m);
  assert.equal(read('plugin.json'), original);
});
