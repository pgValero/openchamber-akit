import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SERVICE = resolve('service/main.js');
const TOKEN = 'test-token';

const PAYLOAD = {
  manifests: { user: null, project: '/repo/.akit.yaml' },
  subscriptions: [
    {
      kind: 'rules',
      name: 'style',
      source: 'https://github.com/acme/kits',
      scope: 'project',
      resolved_to: '/cache/kits',
      problem: null,
      parts: [{ name: 'style', found_as: 'style', relative: 'rules/style.md', targets: [] }],
    },
  ],
};

async function startService(env) {
  const child = spawn(process.execPath, [SERVICE], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`service exited: ${stderr}`);
    try {
      const res = await fetch(`http://127.0.0.1:${env.OPENCHAMBER_SERVICE_PORT}/health`, {
        headers: { Authorization: `Bearer ${env.OPENCHAMBER_SERVICE_TOKEN}` },
      });
      if (res.ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 30));
  }
  child.kill();
  throw new Error('service did not start');
}

let port = 45900 + Math.floor(Math.random() * 500);

test('service runs akit, normalizes and returns descriptions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'akit-bin-'));
  const cwd = await mkdtemp(join(tmpdir(), 'akit-cwd-'));
  const doctor = { healthy: false, findings: [{ check: 'collision', what: 'Two kits want x', fix: 'akit render' }] };
  await writeFile(
    join(dir, 'akit'),
    `#!/bin/sh\nif [ "$1" = "doctor" ]; then\ncat <<'EOF'\n${JSON.stringify(doctor)}\nEOF\nexit 2\nfi\ncat <<'EOF'\n${JSON.stringify(PAYLOAD)}\nEOF\n`,
  );
  await chmod(join(dir, 'akit'), 0o755);
  const servicePort = String(port++);
  const child = await startService({
    PATH: `${dir}:${process.env.PATH}`,
    OPENCHAMBER_SERVICE_PORT: servicePort,
    OPENCHAMBER_SERVICE_TOKEN: TOKEN,
  });
  t.after(() => child.kill());
  const res = await fetch(`http://127.0.0.1:${servicePort}/inventory?cwd=${encodeURIComponent(cwd)}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.analysis.items.length, 1);
  assert.equal(body.analysis.items[0].scope, 'project');
  assert.equal(body.analysis.items[0].status, 'none');
  assert.equal(body.descriptions['/cache/kits/rules/style.md'], null);
  assert.equal(body.home.length > 0, true);
  assert.equal(body.doctor.findings[0].what, 'Two kits want x');
  assert.equal(body.doctor.findings[0].fix, 'akit render');
});

test('service explains when akit and uvx are missing', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'akit-cwd-'));
  const empty = await mkdtemp(join(tmpdir(), 'akit-empty-'));
  const servicePort = String(port++);
  const child = await startService({
    PATH: empty,
    OPENCHAMBER_SERVICE_PORT: servicePort,
    OPENCHAMBER_SERVICE_TOKEN: TOKEN,
  });
  t.after(() => child.kill());
  const res = await fetch(`http://127.0.0.1:${servicePort}/inventory?cwd=${encodeURIComponent(cwd)}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  const body = await res.json();
  assert.equal(res.status, 500);
  assert.match(body.error, /Cannot run akit list/);
});

test('service caches briefly and bypasses the cache on fresh=1', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'akit-bin-'));
  const cwd = await mkdtemp(join(tmpdir(), 'akit-cwd-'));
  const counter = join(dir, 'count');
  await writeFile(
    join(dir, 'akit'),
    `#!/bin/sh\nif [ "$1" = "doctor" ]; then\nprintf '{"healthy":true,"findings":[]}\\n'\nexit 0\nfi\necho x >> "${counter}"\ncat <<'EOF'\n${JSON.stringify(PAYLOAD)}\nEOF\n`,
  );
  await chmod(join(dir, 'akit'), 0o755);
  const servicePort = String(port++);
  const child = await startService({
    PATH: `${dir}:${process.env.PATH}`,
    OPENCHAMBER_SERVICE_PORT: servicePort,
    OPENCHAMBER_SERVICE_TOKEN: TOKEN,
  });
  t.after(() => child.kill());
  const get = (fresh) =>
    fetch(`http://127.0.0.1:${servicePort}/inventory?cwd=${encodeURIComponent(cwd)}${fresh ? '&fresh=1' : ''}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    }).then((r) => r.json());
  await get(false);
  await get(false);
  let calls = (await readFile(counter, 'utf8')).trim().split('\n').length;
  assert.equal(calls, 1);
  await get(true);
  calls = (await readFile(counter, 'utf8')).trim().split('\n').length;
  assert.equal(calls, 2);
});

test('service returns file contents and descriptions for content search', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'akit-bin-'));
  const cacheDir = await mkdtemp(join(tmpdir(), 'akit-cache-'));
  const cwd = await mkdtemp(join(tmpdir(), 'akit-cwd-'));
  const skillDir = join(cacheDir, 'skills', 'demo');
  await mkdir(skillDir, { recursive: true });
  const file = join(skillDir, 'SKILL.md');
  await writeFile(file, '---\nname: demo\ndescription: Demo skill\n---\n# Demo\nneedle-body-text\n');
  const payload = {
    manifests: { user: null, project: '/repo/.akit.yaml' },
    subscriptions: [
      {
        kind: 'skills',
        name: 'demo',
        source: 'https://github.com/acme/kits',
        scope: 'project',
        resolved_to: cacheDir,
        problem: null,
        parts: [{ name: 'demo', found_as: 'demo', relative: 'skills/demo', targets: [] }],
      },
    ],
  };
  await writeFile(
    join(dir, 'akit'),
    `#!/bin/sh\nif [ "$1" = "doctor" ]; then\nprintf '{"healthy":true,"findings":[]}\\n'\nexit 0\nfi\ncat <<'EOF'\n${JSON.stringify(payload)}\nEOF\n`,
  );
  await chmod(join(dir, 'akit'), 0o755);
  const servicePort = String(port++);
  const child = await startService({
    PATH: `${dir}:${process.env.PATH}`,
    OPENCHAMBER_SERVICE_PORT: servicePort,
    OPENCHAMBER_SERVICE_TOKEN: TOKEN,
  });
  t.after(() => child.kill());
  const res = await fetch(`http://127.0.0.1:${servicePort}/inventory?cwd=${encodeURIComponent(cwd)}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.match(body.contents[file], /needle-body-text/);
  assert.equal(body.descriptions[file], 'Demo skill');
});

test('service reports a crashed akit without the install hint', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'akit-bin-'));
  const cwd = await mkdtemp(join(tmpdir(), 'akit-cwd-'));
  await writeFile(join(dir, 'akit'), '#!/bin/sh\necho "boom" >&2\nexit 1\n');
  await chmod(join(dir, 'akit'), 0o755);
  const servicePort = String(port++);
  const child = await startService({
    PATH: `${dir}:${process.env.PATH}`,
    OPENCHAMBER_SERVICE_PORT: servicePort,
    OPENCHAMBER_SERVICE_TOKEN: TOKEN,
  });
  t.after(() => child.kill());
  const res = await fetch(`http://127.0.0.1:${servicePort}/inventory?cwd=${encodeURIComponent(cwd)}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  const body = await res.json();
  assert.equal(res.status, 500);
  assert.equal(body.error, 'boom');
  assert.equal(/Install it/.test(body.error), false);
});

test('service starts akit update per scope and rejects concurrent updates', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'akit-bin-'));
  const cwd = await mkdtemp(join(tmpdir(), 'akit-cwd-'));
  const log = join(dir, 'update.log');
  await writeFile(
    join(dir, 'akit'),
    `#!/bin/sh\nif [ "$1" = "update" ]; then\n  echo "$@" >> "${log}"\n  sleep 0.3\n  printf '{"command":"update","changed":true,"moved":[{"kind":"skills"}],"notes":[]}\\n'\n  exit 0\nfi\nif [ "$1" = "doctor" ]; then\n  printf '{"healthy":true,"findings":[]}\\n'\n  exit 0\nfi\ncat <<'EOF'\n${JSON.stringify(PAYLOAD)}\nEOF\n`,
  );
  await chmod(join(dir, 'akit'), 0o755);
  const servicePort = String(port++);
  const child = await startService({
    PATH: `${dir}:${process.env.PATH}`,
    OPENCHAMBER_SERVICE_PORT: servicePort,
    OPENCHAMBER_SERVICE_TOKEN: TOKEN,
  });
  t.after(() => child.kill());
  const post = (body) =>
    fetch(`http://127.0.0.1:${servicePort}/update`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const bad = await post({ cwd, scope: 'everywhere' });
  assert.equal(bad.status, 400);
  const first = await post({ cwd, scope: 'project' });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { started: true, scope: 'project' });
  const second = await post({ cwd, scope: 'global' });
  assert.equal(second.status, 409);
  await new Promise((r) => setTimeout(r, 700));
  assert.match(await readFile(log, 'utf8'), /update --project --json/);
  const third = await post({ cwd, scope: 'global' });
  assert.equal(third.status, 200);
  await new Promise((r) => setTimeout(r, 700));
  assert.match(await readFile(log, 'utf8'), /update --global --json/);
});

test('service reads a file for the panel viewer', async (t) => {
  const file = join(await mkdtemp(join(tmpdir(), 'akit-file-')), 'SKILL.md');
  await writeFile(file, '---\nname: x\n---\n# X\n');
  const servicePort = String(port++);
  const child = await startService({ OPENCHAMBER_SERVICE_PORT: servicePort, OPENCHAMBER_SERVICE_TOKEN: TOKEN });
  t.after(() => child.kill());
  const get = (filePath) =>
    fetch(`http://127.0.0.1:${servicePort}/file?path=${encodeURIComponent(filePath)}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
  const ok = await get(file);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).content, '---\nname: x\n---\n# X\n');
  const missing = await get(join(file, '..', 'nope.md'));
  assert.equal(missing.status, 404);
  const relative = await get('relative.md');
  assert.equal(relative.status, 404);
  const skillDir = join(file, '..');
  const fromDir = await get(skillDir);
  assert.equal(fromDir.status, 200);
  assert.equal((await fromDir.json()).content, '---\nname: x\n---\n# X\n');
});

test('service rejects bad folder and unauthorized calls', async (t) => {
  const servicePort = String(port++);
  const child = await startService({ OPENCHAMBER_SERVICE_PORT: servicePort, OPENCHAMBER_SERVICE_TOKEN: TOKEN });
  t.after(() => child.kill());
  const bad = await fetch(`http://127.0.0.1:${servicePort}/inventory?cwd=relative`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(bad.status, 500);
  assert.match((await bad.json()).error, /Missing or invalid folder/);
  const unauth = await fetch(`http://127.0.0.1:${servicePort}/health`);
  assert.equal(unauth.status, 401);
});
