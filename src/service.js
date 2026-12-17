// Read-only akit inventory for the active project: one `akit list --json` per refresh.
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute } from 'node:path';
import { createServiceHost } from '@openchamber/sdk';
import { frontmatterDescription, normalizeList } from './model.js';

const PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
if (!PORT || !TOKEN) {
  console.error('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required');
  process.exit(1);
}

const host = createServiceHost({ env: process.env });
const MAX_OUTPUT = 20 * 1024 * 1024;

function run(cmd, args, { cwd, timeout }) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: MAX_OUTPUT, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error && typeof error.code === 'string') {
        reject(error);
        return;
      }
      resolve({
        code: error ? (Number.isInteger(error.code) ? error.code : 1) : 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr || error?.message || ''),
      });
    });
  });
}

async function akitJson(cwd) {
  let detail = '';
  let missing = false;
  try {
    const r = await run('akit', ['list', '--json'], { cwd, timeout: 20000 });
    if (r.code === 0 && r.stdout.trim()) return r.stdout;
    detail = (r.stderr || r.stdout || `akit exited ${r.code}`).trim();
  } catch (e) {
    detail = String(e?.message ?? e);
    missing = /not found|no such file|cannot start|ENOENT|program not found/i.test(detail);
    if (!missing) throw new Error(detail);
  }
  if (missing) {
    try {
      const r = await run('uvx', ['--from', 'federated-agent-kits', 'akit', 'list', '--json'], { cwd, timeout: 60000 });
      if (r.code === 0 && r.stdout.trim()) return r.stdout;
      detail = `${detail}\nuvx: ${(r.stderr || r.stdout || `exited ${r.code}`).trim()}`;
    } catch (e) {
      detail = `${detail}\nuvx: ${String(e?.message ?? e)}`;
    }
  }
  throw new Error(`Cannot run akit list. Install it with: uv tool install federated-agent-kits\n${detail}`.trim());
}

async function worktreeRoot(cwd) {
  try {
    const r = await run('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 5000 });
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  } catch {}
  return cwd;
}

async function readDescriptions(items) {
  const out = {};
  const seen = new Set();
  await Promise.all(
    items.map(async (item) => {
      if (!item.filePath || seen.has(item.filePath)) return;
      seen.add(item.filePath);
      try {
        out[item.filePath] = frontmatterDescription(await readFile(item.filePath, 'utf8'));
      } catch {
        out[item.filePath] = null;
      }
    }),
  );
  return out;
}

// Local-only: watch .akit.yaml at the worktree root and the user manifest.
const watches = new Map();

function syncWatches(cwd, root, userManifest) {
  const targets = [];
  if (root) targets.push([root, '.akit.yaml']);
  if (userManifest) targets.push([dirname(userManifest), basename(userManifest)]);
  const next = new Set();
  for (const [dir, name] of targets) {
    const signature = `${dir}\0${name}`;
    next.add(signature);
    if (watches.has(signature)) continue;
    try {
      const watcher = watch(dir, (_event, filename) => {
        if (filename && String(filename) !== name) return;
        const entry = watches.get(signature);
        if (entry) host.emit('akit-changed', { cwd: entry.cwd }).catch(() => {});
      });
      watcher.on('error', () => {
        try { watcher.close(); } catch {}
        watches.delete(signature);
      });
      watcher.unref?.();
      watches.set(signature, { watcher, cwd });
    } catch {}
  }
  for (const [signature, entry] of watches) {
    if (!next.has(signature)) {
      try { entry.watcher.close(); } catch {}
      watches.delete(signature);
    } else {
      entry.cwd = cwd;
    }
  }
}

async function inventory(cwd) {
  if (!cwd || !isAbsolute(cwd)) throw new Error('Missing or invalid folder.');
  const info = await stat(cwd).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`Folder not found: ${cwd}`);
  const [stdout, root] = await Promise.all([akitJson(cwd), worktreeRoot(cwd)]);
  const payload = JSON.parse(stdout);
  const analysis = normalizeList(payload);
  const descriptions = await readDescriptions(analysis.items);
  syncWatches(cwd, root, payload.manifests?.user ?? null);
  return { cwd, home: homedir(), analysis, descriptions };
}

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

const server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    json(res, 401, { error: 'unauthorized' });
    return;
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/health') {
    json(res, 200, { ok: true });
    return;
  }
  if (url.pathname === '/inventory' && req.method === 'GET') {
    inventory(url.searchParams.get('cwd') ?? '').then(
      (body) => json(res, 200, body),
      (e) => json(res, 500, { error: String(e?.message ?? e) }),
    );
    return;
  }
  json(res, 404, { error: 'not-found' });
});

server.listen(PORT, '127.0.0.1');
