import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const evidence = 'benchmarks/evidence.json';

// Bind a run to the files that would be committed, including new files before staging.
// Exclude the signed report itself so attaching it leaves the identity unchanged.
export function sourceHash(root = resolve(import.meta.dirname, '..')) {
  const files = execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean).sort();
  if (!files.includes('package.json')) throw new Error('Run inside the Creole checkout');
  const hash = createHash('sha256');
  for (const file of files) {
    if (file === evidence) continue;
    const path = join(root, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue; // pending deletion
    if (!stat.isFile()) throw new Error('Expected regular file: ' + file);
    hash.update(JSON.stringify([file, stat.mode & 0o111 ? 1 : 0, stat.size])).update(readFileSync(path));
  }
  return hash.digest('hex');
}
