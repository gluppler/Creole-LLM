import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { skillMetadata } from '../lib/creole-graph.mjs';
import { stableVersion } from './semver.mjs';

export function* manifests(root, dir = '') {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const { name } = entry;
    const file = join(dir, name);
    if (entry.isDirectory()) {
      if (name !== '.git' && name !== 'node_modules') yield* manifests(root, file);
    } else if (name === 'plugin.json' || name === 'marketplace.json' || (dir === 'hooks' && name.endsWith('.json'))) {
      if (!entry.isFile()) throw new Error('Expected regular manifest: ' + file);
      yield file;
    }
  }
}

// Read the bundled commands as data. Never execute a hook to discover its target.
function commandPath(command) {
  const direct = /^node "(?:CREOLE_DIR|\$\{(?:QODER|CURSOR)_PLUGIN_ROOT\}|\$PLUGIN_ROOT)\/([^"]+)"(?: \|\| exit 0)?$/.exec(command);
  const powershell = /^if \(Get-Command node -ErrorAction SilentlyContinue\) \{ node "\$env:PLUGIN_ROOT\/([^"]+)" \}$/.exec(command);
  if (direct || powershell) return (direct ?? powershell)[1];
  const inline = /^node -e "const root=([^;]+);if\(root\)import\(require\('node:url'\).pathToFileURL\(require\('node:path'\).join\(root,'([^']+)','([^']+)'\)\).href\).catch\(\(\)=>\{\}\)"( codex)?$/.exec(command);
  if (inline && inline[1] === (inline[4] ? 'process.env.PLUGIN_ROOT' :
    'process.env.CLAUDE_PLUGIN_ROOT||process.env.PLUGIN_ROOT||process.env.GROK_PLUGIN_ROOT'))
    return `${inline[2]}/${inline[3]}`;
  throw new Error(`unrecognized hook command: ${command}`);
}

export function checkManifests(root) {
  root = realpathSync(root);
  const read = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
  const { version } = read('package.json');
  if (typeof version !== 'string' || !stableVersion.test(version)) throw new Error('Invalid package version');
  const skill = join(root, 'skills/creole/SKILL.md');
  if (existsSync(skill) && skillMetadata(readFileSync(skill, 'utf8')).version !== version)
    throw new Error('SKILL.md version differs from package.json');
  function check(path, dir = root) {
    if (!path || isAbsolute(path) || path.split(/[\\/]/).includes('..')) throw new Error(`invalid relative path: ${path}`);
    const target = realpathSync(join(dir, path));
    if (/\.(mjs|json|md)$/i.test(path) && !statSync(target).isFile()) throw new Error('Expected a file: ' + path);
    if (target !== root && !target.startsWith(root + sep)) throw new Error(`path outside project: ${path}`);
  }

  for (const file of manifests(root)) {
    try {
      const data = read(file);
      if (file.startsWith('hooks' + sep)) {
        const events = Object.values(data.hooks);
        if (!events.length || events.some(groups => !Array.isArray(groups) || !groups.length)) throw new Error('Empty hook event');
        for (const path of data.modules ?? []) check(path, join(root, 'hooks'));
        for (const group of events.flat()) {
          if (group.hooks && !group.hooks.length) throw new Error('Empty hook group');
          for (const hook of group.hooks ?? [group]) {
            if ('command' in hook) check(commandPath(hook.command));
            else {
              check(commandPath(hook.bash));
              check(commandPath(hook.powershell));
            }
          }
        }
      } else {
        for (const plugin of [data, ...(data.plugins ?? [])]) {
          if (!plugin.name) throw new Error('Missing name');
          if ('version' in plugin && plugin.version !== version) throw new Error(`version ${plugin.version} != ${version}`);
          for (const key of ['skills', 'rules', 'hooks', 'systemPromptPath', 'source']) {
            if (key in plugin) check(plugin[key]?.path ?? plugin[key]);
          }
        }
      }
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
  }
}
