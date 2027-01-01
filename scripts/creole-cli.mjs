#!/usr/bin/env node
import { lstatSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dataDir, sessionDir, loadGraph, loadState, loadUsers, lock, unlock, MAX_SESSION_BYTES } from '../lib/creole-core.mjs';

const args = process.argv.slice(2);
const confirm = args.length === 2 && args[0] === 'clean' && args[1] === '--confirm';
if (!confirm && !(args.length === 1 && ['status', 'clean'].includes(args[0]))) {
  console.error('Usage: creole status | creole clean [--confirm]');
  process.exit(2);
}

function valid(dir, name) {
  const file = join(dir, name);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_SESSION_BYTES) return false;
  const text = () => readFileSync(file, 'utf8');
  switch (name) {
    case 'users.json': return loadUsers(dir) !== null;
    case 'graph.json': return loadGraph(dir) !== null;
    case 'state.json':
      loadState(dir);
      return typeof JSON.parse(text())?.armed === 'boolean';
    case 'gap.json':
    case 'ended.json': {
      const marker = JSON.parse(text());
      return Object.keys(marker).length === 1 && Number.isFinite(Date.parse(marker.time));
    }
    case 'log.jsonl':
      return text().trim().split('\n').every(line => {
        const entry = JSON.parse(line);
        return ['merge', 'trigger', 'pass_warning', 'degraded', 'restored'].includes(entry.event) ||
          (['graph', 'delta'].includes(entry.kind) && Number.isSafeInteger(entry.pass));
      });
    default: return false;
  }
}

function records(dir, held = false) {
  try {
    if (realpathSync.native(dir) !== dir) return null;
    const names = readdirSync(dir).filter(name => !held || name !== 'users.lock');
    if (names.some(name => ['users.json', 'graph.json', 'state.json'].includes(name)) &&
        names.every(name => valid(dir, name))) return names;
  } catch {} // Keep unreadable or damaged records.
  return null;
}

function clean(dir) {
  if (!dir || !records(dir)) return false;
  if (!confirm) return true;
  const held = join(dir, 'users.lock');
  if (!lock(held)) return false;
  try {
    const files = records(dir, true);
    if (!files) return false;
    for (const name of files) unlinkSync(join(dir, name));
  } finally {
    unlock(held);
  }
  rmdirSync(dir);
  return true;
}

const base = resolve(dataDir(process.env));
const parent = join(base, 'sessions');
console.log('Sessions:', parent);
let entries = [];
try {
  if (realpathSync.native(parent) !== parent) {
    console.error('Skipping linked sessions path.');
  } else {
    entries = readdirSync(parent, { withFileTypes: true });
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
let count = 0;
for (const entry of entries) {
  if (entry.isDirectory() && clean(sessionDir(base, entry.name))) count++;
}
console.log(confirm ? 'Removed:' : 'Eligible:', count, 'Skipped:', entries.length - count);
if (args[0] === 'clean' && !confirm) console.log('Dry run. Run creole clean --confirm to delete eligible sessions.');
