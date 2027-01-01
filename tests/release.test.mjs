import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { guard, prepare, publish } from '../scripts/release.mjs';

const sha = 'a'.repeat(40);
const tag = 'v2.1.0';
const bytes = Buffer.from('package');
const asset = { name: 'creole-2.1.0.tgz', bytes, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
const input = { sha, tag, asset };
const upload = 'https://uploads.github.com/repos/test/repo/releases/7/assets';

function github() {
  const state = { ref: null, release: null, writes: [] };
  state.api = async (path, method = 'GET', body) => {
    const { release } = state;
    if (method !== 'GET') state.writes.push(path);
    switch (method + ' ' + path) {
      case 'GET /git/ref/tags/' + tag: return state.ref;
      case 'POST /git/refs':
        assert.deepEqual(body, { ref: 'refs/tags/' + tag, sha });
        return state.ref = { ref: body.ref, object: { type: 'commit', sha } };
      case 'GET /releases/tags/' + tag: return release?.draft ? null : release;
      case 'GET /releases?per_page=100&page=1': return release ? [release] : [];
      case 'POST /releases':
        assert.equal(body.target_commitish, sha);
        assert.equal(body.tag_name, tag);
        assert.equal(body.draft, true);
        assert.equal(body.generate_release_notes, true);
        return state.release = { id: 7, ...body, assets: [], upload_url: upload + '{?name,label}' };
      case 'POST ' + upload + '?name=' + asset.name: {
        assert.deepEqual(body, bytes);
        if (state.interrupt) throw new Error('upload interrupted');
        const file = { name: asset.name, state: 'uploaded', digest: asset.digest };
        release.assets.push(file);
        return file;
      }
      case 'DELETE /releases/assets/10':
        assert.equal(release.draft, true);
        assert.equal(release.assets[0].size, 0);
        release.assets = [];
        return null;
      case 'PATCH /releases/7':
        assert.equal(release.assets.length, 1);
        assert.equal(body.draft, false);
        return Object.assign(release, body);
      default: assert.fail(method + ' ' + path);
    }
  };
  return state;
}

test('publish pins tag and release to the exact commit and reruns without writes', async () => {
  const state = github();
  await publish(input, state.api);
  assert.equal(state.ref.object.sha, sha);
  assert.equal(state.release.draft, false);
  state.writes.length = 0;
  await publish(input, state.api);
  assert.deepEqual(state.writes, []);
});

test('retry resumes the same draft after an interrupted upload', async () => {
  const state = github();
  state.interrupt = true;
  await assert.rejects(publish(input, state.api), /upload interrupted/);
  const draft = state.release;
  assert.equal(draft.draft, true);
  state.interrupt = false;
  await publish(input, state.api);
  assert.equal(state.release, draft);
  assert.equal(draft.draft, false);
  assert.equal(state.writes.filter(path => path === '/releases').length, 1);
});

test('publish refuses a tag pointing to another commit without writes', async () => {
  const state = github();
  state.ref = { ref: 'refs/tags/' + tag, object: { type: 'commit', sha: 'b'.repeat(40) } };
  await assert.rejects(publish(input, state.api));
  assert.deepEqual(state.writes, []);
});

test('publish refuses to replace an asset with a conflicting digest', async () => {
  const state = github();
  await publish(input, state.api);
  state.release.assets[0].digest = 'sha256:' + '0'.repeat(64);
  state.writes.length = 0;
  await assert.rejects(publish(input, state.api));
  assert.deepEqual(state.writes, []);
});

test('a release needs the tested main push, full history and the signed gate before token access', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_SHA: sha };
  guard(env, sha);
  for (const change of [{ GITHUB_ACTIONS: '' }, { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REF: 'refs/heads/dev' },
    { GITHUB_REF: 'refs/tags/v2.1.0' }, { GITHUB_SHA: 'b'.repeat(40) }]) assert.throws(() => guard({ ...env, ...change }, sha));
  const yaml = readFileSync('.github/workflows/test.yml', 'utf8');
  const [checks, release, npm] = yaml.split(/\n  (?:release|npm):\n/);
  assert.match(checks, /run: npm run verify/);
  assert.doesNotMatch(checks, /contents: write|GITHUB_TOKEN|id-token: write/);
  assert.match(release, /needs: test\s+if: github.event_name == 'push' && github.ref == 'refs\/heads\/main'/);
  assert.match(release, /ref: \$\{\{ github.sha \}\}\s+fetch-depth: 0/);
  assert.match(release, /CREOLE_BENCHMARK_PUBLIC_KEY[\s\S]*release.mjs prepare[\s\S]*GITHUB_TOKEN[\s\S]*release.mjs publish/);
  assert.doesNotMatch(release, /id-token: write/);
  assert.match(npm, /needs: release\s+if: .+github.event_name == 'push' && github.ref == 'refs\/heads\/main'/);
  assert.match(npm, /environment: npm[\s\S]+group: creole-llm-npm\s+queue: max/);
  assert.match(npm, /contents: read\s+id-token: write/);
  assert.match(npm, /needs\.release\.outputs\.tag[\s\S]+needs\.release\.outputs\.digest[\s\S]+node scripts\/npm-release\.mjs/);
  assert.doesNotMatch(npm, /contents: write|secrets\./);
  assert.doesNotMatch(yaml, /NODE_AUTH_TOKEN|NPM_TOKEN|local-loop\.mjs|improve\.mjs|pull_request_target/);
});

test('publication stops if the tag changes during upload', async () => {
  const state = github();
  await assert.rejects(publish(input, async (...args) => {
    const result = await state.api(...args);
    if (args[0].startsWith(upload)) state.ref.object.sha = 'c'.repeat(40);
    return result;
  }), /Refusing/);
  assert.equal(state.release.draft, true);
});

test('release staging numbers the tarball and metadata without editing the tagged tree', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'creole-archive-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  mkdirSync(join(cwd, 'skills/creole'), { recursive: true });
  writeFileSync(join(cwd, 'skills/creole/SKILL.md'), '---\nmetadata:\n  version: "2.1.0"\n---\n');
  const writePackage = version => writeFileSync(join(cwd, 'package.json'),
    JSON.stringify({ name: 'creole-llm', version, files: ['skills/'] }, null, 2));
  writePackage('2.1.0');
  git('add', '.');
  git('commit', '-qm', 'feat: initial');
  git('tag', 'v2.1.0');
  git('commit', '--allow-empty', '-qm', 'fix: patch');
  const plan = await prepare(cwd);
  assert.equal(plan.sha, git('rev-parse', 'HEAD'));
  assert.equal(plan.tag, 'v2.1.1');
  assert.equal(plan.asset.name, 'creole-llm-2.1.1.tgz');
  const extract = file => execFileSync('tar', ['-xzOf', '-', 'package/' + file], { input: plan.asset.bytes, encoding: 'utf8' });
  assert.equal(JSON.parse(extract('package.json')).version, '2.1.1');
  assert.match(extract('skills/creole/SKILL.md'), /version: "2\.1\.1"/);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('tag', '--list'), 'v2.1.0');
  writePackage('2.0.0');
  await assert.rejects(prepare(cwd), /Dirty/);
  git('commit', '-qam', 'chore: rollback');
  await assert.rejects(prepare(cwd), /advance/);
});

test('retry clears only an empty starter for the expected asset on its own draft', async () => {
  const state = github();
  state.interrupt = true;
  await assert.rejects(publish(input, state.api), /interrupted/);
  state.interrupt = false;
  const file = { name: asset.name, id: 10, state: 'starter', size: 1 };
  state.release.assets.push(file);
  state.writes.length = 0;
  await assert.rejects(publish(input, state.api), /incomplete/);
  assert.deepEqual(state.writes, []);
  file.size = 0;
  await publish(input, state.api);
  assert.equal(state.writes[0], '/releases/assets/10');
  assert.equal(state.release.draft, false);
});

test('same-tag drafts on separate pages block publication without writes', async () => {
  const state = github();
  const api = (path, ...args) => {
    if (path.endsWith('page=1')) return [{ tag_name: tag }, ...Array(99).fill({ tag_name: 'other' })];
    if (path.endsWith('page=2')) return [{ tag_name: tag }];
    return state.api(path, ...args);
  };
  await assert.rejects(publish(input, api), /Ambiguous/);
  assert.deepEqual(state.writes, []);
});

test('v2.2.5 approval excludes forks, later pushes, merges and a different archive', async () => {
  const { approvedPush, checkApprovedPackage } = await import('../scripts/release.mjs');
  const repo = 'gluppler/Creole-LLM';
  const before = '7f688473454df184e3f955232d3952c4487171a7';
  const parent = '35f07fa7d7800700b28c0efff2cc8fe1c3b702f9';
  assert.equal(approvedPush(repo, before, parent), true);
  assert.equal(approvedPush('fork/Creole-LLM', before, parent), false);
  assert.equal(approvedPush(repo, sha, parent), false);
  assert.equal(approvedPush(repo, before, sha), false);
  assert.equal(approvedPush(repo, before, parent + ' ' + sha), false);
  const other = { name: 'creole-llm-2.2.5.tgz', bytes: gzipSync('changed') };
  assert.throws(() => checkApprovedPackage('v2.2.5', other), /Unapproved/);
  assert.throws(() => checkApprovedPackage('v2.2.6', asset), /Unapproved/);
});
