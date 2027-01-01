// Publish the exact GitHub asset with GitHub Actions OIDC. Never rebuild it here.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { guard } from './release.mjs';
import { newer, stableVersion } from './semver.mjs';

const repo = 'gluppler/Creole-LLM';
const registry = 'https://registry.npmjs.org';

export async function publishNpm(tag, expected, request, upload, delay = wait) {
  if (typeof tag !== 'string' || !tag.startsWith('v') || !stableVersion.test(tag.slice(1)))
    throw new Error('Invalid release tag');
  const version = tag.slice(1);
  const name = 'creole-llm-' + version + '.tgz';
  const asset = await request('https://github.com/' + repo + '/releases/download/' + tag + '/' + name);
  if (!asset.ok) throw new Error('GitHub download returned ' + asset.status);
  const bytes = Buffer.from(await asset.arrayBuffer());
  if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== expected)
    throw new Error('GitHub package digest mismatch');
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  async function registered() {
    const response = await request(registry + '/creole-llm');
    if (!response.ok) throw new Error('npm registry returned ' + response.status);
    const { versions, 'dist-tags': tags } = await response.json();
    const advances = newer(version, tags.latest);
    if (Object.hasOwn(versions, version)) {
      if (versions[version]?.dist?.integrity !== integrity) throw new Error('npm package integrity mismatch');
      if (advances) throw new Error('npm latest has not advanced to the uploaded version');
      return true;
    }
    if (!advances) throw new Error('Refusing to move npm latest backwards');
    return false;
  }
  if (await registered()) return;
  await upload(name, bytes);
  // Only retry the metadata read. The upload may already be public.
  for (const ms of [0, 1000, 3000, 10000, 30000]) {
    if (ms) await delay(ms);
    if (await registered()) return;
  }
  throw new Error('Version missing from npm after upload. Retry the failed job.');
}

function upload(name, bytes) {
  const cwd = mkdtempSync(join(tmpdir(), 'creole-npm-'));
  try {
    writeFileSync(join(cwd, name), bytes, { flag: 'wx' });
    execFileSync('npm', ['publish', name, '--ignore-scripts', '--access', 'public', '--registry', registry],
      { cwd, stdio: 'inherit' });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function main(env) {
  guard(env, execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  if (env.GITHUB_REPOSITORY !== repo || !env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)
    throw new Error('Expected the Creole npm job with OIDC enabled');
  const npm = execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim();
  if (newer('11.5.1', npm)) throw new Error('Trusted publishing requires npm 11.5.1 or newer');
  const request = url => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(60000) });
  await publishNpm(env.RELEASE_TAG, env.RELEASE_DIGEST, request, upload);
  console.log('Verified npm package for', env.RELEASE_TAG);
}

if (import.meta.main) main(process.env).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
