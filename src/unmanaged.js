// Skills and agents OpenCode can see on disk that akit does not manage.
import { readdir, readFile, realpath } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { frontmatterDescription } from './model.js';

const MAX_DEPTH = 6;

function frontmatterName(text) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text ?? '');
  if (!head) return null;
  for (const line of head[1].split(/\r?\n/)) {
    const match = /^name:\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[1].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    return value.trim() || null;
  }
  return null;
}

async function readMeta(file) {
  try {
    const text = await readFile(file, 'utf8');
    return { name: frontmatterName(text), description: frontmatterDescription(text) };
  } catch {
    return { name: null, description: null };
  }
}

async function listDir(dir) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// opencode: *.md at the source root, or any directory holding SKILL.md (not searched inside).
async function collectSkills(dir, scope, out, depth = 0) {
  const entries = await listDir(dir);
  if (entries.some((entry) => entry.isFile() && entry.name === 'SKILL.md')) {
    const file = join(dir, 'SKILL.md');
    const meta = await readMeta(file);
    out.push({ kind: 'skills', name: meta.name || basename(dir), description: meta.description, file, scope });
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isFile() && depth === 0 && entry.name.endsWith('.md')) {
      const meta = await readMeta(full);
      out.push({ kind: 'skills', name: meta.name || entry.name.slice(0, -3), description: meta.description, file: full, scope });
    } else if (entry.isDirectory() && depth < MAX_DEPTH) {
      await collectSkills(full, scope, out, depth + 1);
    }
  }
}

// opencode agents: .md files at any depth; nested paths become part of the id.
async function collectAgents(dir, scope, out, depth = 0, rel = '') {
  const entries = await listDir(dir);
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isFile() && entry.name.endsWith('.md')) {
      const meta = await readMeta(full);
      out.push({ kind: 'agents', name: meta.name || relPath.slice(0, -3), description: meta.description, file: full, scope });
    } else if (entry.isDirectory() && depth < MAX_DEPTH) {
      await collectAgents(full, scope, out, depth + 1, relPath);
    }
  }
}

export async function scanUnmanaged({ root, home, rendered = [] }) {
  const found = [];
  const sources = [
    ['skills', join(root, '.opencode', 'skills'), 'project'],
    ['skills', join(root, '.claude', 'skills'), 'project'],
    ['skills', join(root, '.agents', 'skills'), 'project'],
    ['skills', join(root, '.codex', 'skills'), 'project'],
    ['skills', join(root, '.cursor', 'skills'), 'project'],
    ['skills', join(root, '.github', 'skills'), 'project'],
    ['skills', join(home, '.config', 'opencode', 'skills'), 'global'],
    ['skills', join(home, '.claude', 'skills'), 'global'],
    ['skills', join(home, '.agents', 'skills'), 'global'],
    ['skills', join(home, '.codex', 'skills'), 'global'],
    ['skills', join(home, '.cursor', 'skills'), 'global'],
    ['skills', join(home, '.copilot', 'skills'), 'global'],
    ['agents', join(root, '.opencode', 'agents'), 'project'],
    ['agents', join(home, '.config', 'opencode', 'agents'), 'global'],
  ];
  for (const [kind, dir, scope] of sources) {
    if (kind === 'skills') await collectSkills(dir, scope, found);
    else await collectAgents(dir, scope, found);
  }

  const renderedPaths = rendered.filter(Boolean).map((path) => resolve(path));
  const isRendered = (file) => renderedPaths.some((path) => file === path || file.startsWith(path + sep));
  const seen = new Set();
  const items = [];
  for (const entry of found) {
    const file = resolve(entry.file);
    if (isRendered(file)) continue;
    let real = file;
    try {
      real = await realpath(file);
    } catch {}
    if (seen.has(real)) continue;
    seen.add(real);
    items.push({
      key: `unmanaged|${entry.kind}|${entry.scope}|${file}`,
      kind: entry.kind,
      name: entry.name,
      scope: entry.scope,
      path: file,
      description: entry.description ?? null,
    });
  }
  const order = { skills: 0, agents: 1 };
  items.sort(
    (a, b) =>
      order[a.kind] - order[b.kind] ||
      (a.scope === b.scope ? 0 : a.scope === 'project' ? -1 : 1) ||
      a.name.localeCompare(b.name),
  );
  return items;
}
