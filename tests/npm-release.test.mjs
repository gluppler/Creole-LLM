import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { publishNpm } from '../scripts/npm-release.mjs';

const filename = 'creole-llm-2.1.0.tgz';
const bytes = Buffer.from([31, 139, 8, 0, 255]);
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');

function registry({ latest = '2.0.0', existing, download = bytes, status = 200, visible = true } = {}) {
  const uploads = [];
  const reads = [];
  async function request(url) {
    if (url === 'https://github.com/gluppler/Creole-LLM/releases/download/v2.1.0/' + filename) {
      return new Response(download);
    }
    assert.equal(url, 'https://registry.npmjs.org/creole-llm');
    reads.push(uploads.length);
    const versions = existing ? { '2.1.0': { dist: { integrity: existing } } } : {};
    return Response.json({ 'dist-tags': { latest }, versions }, { status });
  }
  async function upload(name, data) {
    uploads.push([name, Buffer.from(data)]);
    if (visible) {
      existing = integrity;
      latest = '2.1.0';
    }
  }
  return { uploads, reads, run: () => publishNpm('v2.1.0', digest, request, upload, async () => {}) };
}

test('npm publishes the exact GitHub asset and checks the registry again', async () => {
  const npm = registry();
  await npm.run();
  assert.deepEqual(npm.uploads, [[filename, bytes]]);
  assert.deepEqual(npm.reads, [0, 1]);
});

test('npm skips a matching published package', async () => {
  const npm = registry({ latest: '2.1.0', existing: integrity });
  await npm.run();
  assert.deepEqual(npm.uploads, []);
  assert.deepEqual(npm.reads, [0]);
});

for (const [reason, options] of [
  ['conflicting integrity', { latest: '2.1.0', existing: 'sha512-' + Buffer.alloc(64).toString('base64') }],
  ['newer latest', { latest: '2.2.0' }],
  ['wrong latest on an existing version', { latest: '2.0.0', existing: integrity }],
  ['download digest mismatch', { download: Buffer.from('changed') }],
  ['registry error', { status: 503 }],
]) {
  test('npm rejects ' + reason + ' before upload', async () => {
    const npm = registry(options);
    await assert.rejects(npm.run());
    assert.deepEqual(npm.uploads, []);
  });
}

test('npm fails if the version is missing after upload', async () => {
  const npm = registry({ visible: false });
  await assert.rejects(npm.run());
  assert.equal(npm.uploads.length, 1);
  assert.deepEqual(npm.reads, [0, 1, 1, 1, 1, 1]);
});

test('npm refuses local execution before contacting either service', () => {
  const result = spawnSync(process.execPath, ['scripts/npm-release.mjs'], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /exact main push/);
});

test('npm rejects malformed release tags before downloading', async () => {
  for (const tag of [undefined, 'v01.0.0', '2.1.0', 'v2.1.0-rc.1', 'v2.1.0/../../other'])
    await assert.rejects(publishNpm(tag, digest, assert.fail, assert.fail), /Invalid release tag/);
});
