// Keep the runtime and benchmark code out of the publishing step.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { newer, stableVersion } from './semver.mjs';

const root = resolve(import.meta.dirname, '..');
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const first = '7995f3d9dba78f99ba0d1107112560892e2498c4';

export function guard(env, head) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== 'refs/heads/main' ||
      !/^[a-f0-9]{40}$/.test(head) || env.GITHUB_SHA !== head)
    throw new Error('Release requires the exact main push checkout');
}

// The single approval push may ship only the already tested v2.1.0 tag.
export function initialRelease({ repository, before, parents, paths, tagSha }) {
  return repository === 'gluppler/Creole-LLM' && before === first && tagSha === first &&
    parents.length === 1 && parents[0] === first && paths.length === 2 &&
    paths[0] === 'scripts/release.mjs' && paths[1] === 'tests/release.test.mjs';
}

function approvalPush(env) {
  if (!env.GITHUB_EVENT_PATH) return false;
  const { before } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  return before === first && initialRelease({
    repository: env.GITHUB_REPOSITORY, before,
    parents: git(root, 'show', '-s', '--format=%P', 'HEAD').split(' '),
    paths: git(root, 'diff', '--name-only', '--no-renames', first, 'HEAD').split('\n'),
    tagSha: git(root, 'rev-parse', 'refs/tags/v2.1.0'),
  });
}

function checkInitial(tag, asset) {
  // Node builds can compress identical tar streams differently. Pin the whole tar, including modes.
  if (tag !== 'v2.1.0' || asset.name !== 'creole-llm-2.1.0.tgz' ||
      digest(gunzipSync(asset.bytes, { maxOutputLength: 1024 * 1024 })) !==
      'sha256:a00b2e0a246102480006311c411aa4ea4f1e50a3e006f068297be3a59af19558')
    throw new Error('Unapproved v2.1.0 package');
}

export async function prepare(cwd, initial = false) {
  const { releaseVersion, setVersion } = await import('./version.mjs');
  const { checkManifests } = await import('./manifests.mjs');
  const sha = initial ? first : git(cwd, 'rev-parse', 'HEAD');
  if (git(cwd, 'status', '--porcelain')) throw new Error('Dirty release checkout');
  const version = initial ? '2.1.0' : releaseVersion(cwd);
  const tag = 'v' + version;
  const prior = git(cwd, 'tag', '--merged', sha, '--sort=-version:refname').split('\n')
    .find(name => name.startsWith('v') && stableVersion.test(name.slice(1)));
  if (prior && !(prior === tag ? git(cwd, 'rev-parse', prior + '^{}') === sha : newer(version, prior.slice(1))))
    throw new Error('Release ' + tag + ' must advance past ' + prior);
  const stage = mkdtempSync(join(tmpdir(), 'creole-release-'));
  try {
    const archive = join(stage, 'source.tar');
    // Pin archive modes even on a runner with a private umask.
    git(cwd, '-c', 'tar.umask=0022', 'archive', '-o', archive, sha);
    execFileSync('tar', ['-xpf', archive, '-C', stage]);
    setVersion(stage, version);
    checkManifests(stage);
    const packed = execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--offline'], { cwd: stage, encoding: 'utf8' });
    const [pkg] = Object.values(JSON.parse(packed));
    if (pkg.version !== version || pkg.filename !== 'creole-llm-' + version + '.tgz' ||
        pkg.files.some(f => /^(?:thesis|benchmarks|tests|\.github\/workflows)\//.test(f.path)))
      throw new Error('Unexpected release package');
    const bytes = readFileSync(join(stage, pkg.filename));
    return { sha, tag, asset: { name: pkg.filename, bytes, digest: digest(bytes) } };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// The tag endpoint returns published releases. A prior failed upload can leave a draft.
async function findRelease(tag, api) {
  const published = await api('/releases/tags/' + tag);
  if (published) return published;
  let draft;
  for (let page = 1; ; page++) {
    const releases = await api('/releases?per_page=100&page=' + page);
    const matches = releases.filter(r => r.tag_name === tag);
    if (matches.length > 1 || (draft && matches.length)) throw new Error('Ambiguous release drafts');
    draft ??= matches[0];
    if (releases.length < 100) return draft;
  }
}

export async function publish({ sha, tag, asset }, api) {
  if (digest(asset.bytes) !== asset.digest) throw new Error('Local asset digest mismatch');
  const ref = 'refs/tags/' + tag;
  const readTag = () => api('/git/ref/tags/' + tag);
  function checkTag(record) {
    if (record?.ref !== ref || record.object.type !== 'commit' || record.object.sha !== sha)
      throw new Error('Refusing to move or replace ' + tag);
  }
  const existing = await readTag();
  if (existing) checkTag(existing);
  let release = await findRelease(tag, api);
  if (!existing) {
    if (release) throw new Error('Release exists without its tag');
    checkTag(await api('/git/refs', 'POST', { ref, sha }));
  }
  const marker = '<!-- creole ' + sha + ' ' + asset.digest + ' -->';
  const notes = sha === first ? [
    '## Creole 2.1.0',
    '- Opt into shorter instructions and leaner Codex context restores.',
    '- Keep task constraints across compactions and validate subagent updates against transcripts.',
    '- Check changes offline with `npm run verify` and inspect stored sessions with `creole status`.',
    '',
    'Live token and cost savings have not been verified for this version.',
    '',
  ].join('\n') : '';
  release ??= await api('/releases', 'POST', {
    tag_name: tag, target_commitish: sha, name: tag, draft: true, prerelease: false, generate_release_notes: true,
    body: marker + '\n' + notes + '\nDownload the versioned package below.\n\n' + asset.name + ' ' + asset.digest,
  });
  if (release.tag_name !== tag || release.prerelease || !release.body?.includes(marker))
    throw new Error('Unrecognized release for ' + tag);
  if (release.assets.length > 1) throw new Error('Unexpected release assets');
  let [file] = release.assets;
  // A failed GitHub upload can reserve the name with an empty starter on our own draft.
  if (release.draft && file?.name === asset.name && file.state === 'starter' && file.size === 0 &&
      Number.isSafeInteger(file.id) && file.id > 0) {
    checkTag(await readTag());
    await api('/releases/assets/' + file.id, 'DELETE');
    file = null;
  }
  if (!file && release.draft) {
    const url = new URL(release.upload_url.split('{')[0]);
    if (url.origin !== 'https://uploads.github.com') throw new Error('Untrusted upload destination');
    url.searchParams.set('name', asset.name);
    file = await api(url.href, 'POST', asset.bytes);
  }
  if (file?.name !== asset.name || file.state !== 'uploaded' || file.digest !== asset.digest)
    throw new Error('Unexpected or incomplete release asset');
  checkTag(await readTag());
  if (release.draft) release = await api('/releases/' + release.id, 'PATCH', { draft: false, make_latest: 'legacy' });
  if (release.draft !== false || release.tag_name !== tag) throw new Error('Publication incomplete');
  return release;
}

async function github(path, method = 'GET', body) {
  const binary = Buffer.isBuffer(body);
  const url = binary ? path : 'https://api.github.com/repos/' + process.env.GITHUB_REPOSITORY + path;
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(60000),
    headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + process.env.GITHUB_TOKEN,
      'Content-Type': binary ? 'application/gzip' : 'application/json' },
    body: binary ? body : JSON.stringify(body),
  });
  if (method === 'GET' && response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub ' + method + ' ' + path + ' returned ' + response.status);
  return response.status === 204 ? null : response.json();
}

async function main(action) {
  if (action === '--dry-run') {
    const { tag, sha, asset } = await prepare(root);
    console.log('Preview only, no eligibility check or upload:', tag, sha, asset.name, asset.digest);
    return;
  }
  const head = git(root, 'rev-parse', 'HEAD');
  guard(process.env, head);
  const initial = approvalPush(process.env);
  const sha = initial ? first : head;
  const file = join(process.env.RUNNER_TEMP, 'creole-release.json');
  if (action === 'prepare') {
    if (initial) console.log('One-time approval for v2.1.0. Live savings unverified.');
    else {
      const { requireEvidence } = await import('./savings.mjs');
      console.log('Verified', requireEvidence(), 'matched runs against native and every comparison plugin.');
    }
    const { tag, asset } = await prepare(root, initial);
    if (initial) checkInitial(tag, asset);
    writeFileSync(file, JSON.stringify({ sha, tag, asset: { ...asset, bytes: asset.bytes.toString('base64') } }), { flag: 'wx' });
    console.log('Prepared', tag, sha, asset.digest);
  } else if (action === 'publish' && process.env.GITHUB_TOKEN) {
    const plan = JSON.parse(readFileSync(file, 'utf8'));
    if (plan.sha !== sha || !/^v\d+\.\d+\.\d+$/.test(plan.tag)) throw new Error('Mismatched release plan');
    plan.asset.bytes = Buffer.from(plan.asset.bytes, 'base64');
    if (initial) checkInitial(plan.tag, plan.asset);
    const release = await publish(plan, github);
    appendFileSync(process.env.GITHUB_OUTPUT, 'tag=' + plan.tag + '\ndigest=' + plan.asset.digest + '\n');
    console.log('Released', release.html_url);
  } else throw new Error('Missing action or token');
}

if (import.meta.main) main(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
