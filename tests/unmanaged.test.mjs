import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanUnmanaged } from '../src/unmanaged.js';

const skill = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`;

async function put(path, content) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, content);
}

test('scanUnmanaged finds project and global skills and agents, skipping rendered ones', async () => {
  const root = await mkdtemp(join(tmpdir(), 'akit-root-'));
  const home = await mkdtemp(join(tmpdir(), 'akit-home-'));
  const renderedSkill = join(root, '.agents', 'skills', 'rendered');
  await put(join(root, '.opencode', 'skills', 'manual', 'SKILL.md'), skill('manual-skill', 'Manual one'));
  await put(join(root, '.claude', 'skills', 'plain.md'), '---\ndescription: Plain\n---\n');
  await put(join(renderedSkill, 'SKILL.md'), skill('rendered', 'From akit'));
  await put(join(root, '.opencode', 'agents', 'team', 'reviewer.md'), '---\ndescription: Reviews\n---\n');
  await put(join(root, '.codex', 'skills', 'codex-one', 'SKILL.md'), skill('codex-one', 'Codex'));
  await put(join(home, '.agents', 'skills', 'global-one', 'SKILL.md'), skill('global-skill', 'Global'));
  await put(join(home, '.copilot', 'skills', 'copilot-one', 'SKILL.md'), skill('copilot-one', 'Copilot'));
  await put(join(home, '.config', 'opencode', 'agents', 'helper.md'), '---\nname: helper\ndescription: Helps\n---\n');

  const items = await scanUnmanaged({ root, home, rendered: [renderedSkill] });
  assert.deepEqual(
    items.map((item) => [item.kind, item.scope, item.name]),
    [
      ['skills', 'project', 'codex-one'],
      ['skills', 'project', 'manual-skill'],
      ['skills', 'project', 'plain'],
      ['skills', 'global', 'copilot-one'],
      ['skills', 'global', 'global-skill'],
      ['agents', 'project', 'team/reviewer'],
      ['agents', 'global', 'helper'],
    ],
  );
  const manual = items.find((item) => item.name === 'manual-skill');
  assert.equal(manual.description, 'Manual one');
  assert.equal(manual.path.endsWith('/.opencode/skills/manual/SKILL.md'), true);
  assert.equal(items.some((item) => item.name === 'rendered'), false);
});

test('scanUnmanaged skips hidden folders and node_modules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'akit-root-'));
  const home = await mkdtemp(join(tmpdir(), 'akit-home-'));
  await put(join(root, '.opencode', 'skills', '.hidden', 'SKILL.md'), skill('hidden', 'Hidden'));
  await put(join(root, '.opencode', 'skills', 'node_modules', 'x', 'SKILL.md'), skill('dep', 'Dep'));
  assert.deepEqual(await scanUnmanaged({ root, home }), []);
});
