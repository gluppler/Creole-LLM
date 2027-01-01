import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { manifests } from './manifests.mjs';
import { stableVersion } from './semver.mjs';

export function releaseVersion(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  if (git('rev-parse', '--is-shallow-repository').trim() === 'true') {
    throw new Error('Release numbering requires full history, not a shallow checkout');
  }

  // Ignore package edits that left the top-level version unchanged.
  const changes = git('log', '--first-parent', '--format=%H', '--', 'package.json').trim().split('\n');
  const versionAt = commit => JSON.parse(git('show', commit + ':package.json')).version;
  let [anchor] = changes;
  const version = versionAt(anchor);
  if (typeof version !== 'string' || !stableVersion.test(version)) throw new Error('Invalid package version');
  for (const commit of changes.slice(1)) {
    if (versionAt(commit) !== version) break;
    anchor = commit;
  }

  let [major, minor, patch] = version.split('.').map(BigInt);
  const log = git('log', '--first-parent', '--reverse', '-z', '--format=%B', anchor + '..HEAD');
  for (const message of log.split('\0').slice(0, -1)) {
    if (/^[\w-]+(?:\([^\n]*\))?!:/.test(message) || /^BREAKING[ -]CHANGE:/m.test(message)) {
      major++;
      minor = patch = 0n;
    } else if (/^feat(?:\([^\n]*\))?:/.test(message)) {
      minor++;
      patch = 0n;
    } else patch++;
  }
  return [major, minor, patch].join('.');
}

export function setVersion(root, version) {
  if (!stableVersion.test(version)) throw new Error('Invalid release version');
  for (const file of ['package.json', ...manifests(root)]) {
    if (file !== 'package.json' && basename(file) !== 'plugin.json') continue;
    const path = join(root, file);
    const original = readFileSync(path, 'utf8');
    const data = JSON.parse(original);
    if ('version' in data) {
      const text = original.replace(/^  "version": ".*?"/m, `  "version": "${version}"`);
      if (JSON.parse(text).version !== version) throw new Error('Cannot stamp ' + file);
      writeFileSync(path, text);
    }
  }
  const skill = join(root, 'skills/creole/SKILL.md');
  writeFileSync(skill, readFileSync(skill, 'utf8').replace(/^  version: ".*"$/m, `  version: "${version}"`));
}
