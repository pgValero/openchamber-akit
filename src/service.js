// Read-only akit inventory for the active project: one `akit list --json` per refresh.
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute } from 'node:path';
import { createServiceHost } from '@openchamber/sdk';
import { frontmatterDescription, normalizeList } from './model.js';
import { scanUnmanaged } from './unmanaged.js';

const PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
if (!PORT || !TOKEN) {
  console.error('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required');
  process.exit(1);
}

const host = createServiceHost({ env: process.env });
const MAX_OUTPUT = 20 * 1024 * 1024;
const CACHE_MS = 2000;
const WATCH_DEBOUNCE_MS = 250;
const WATCH_IDLE_MS = 10 * 60 * 1000;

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
  const attempt = async () => {
    try {
      const r = await run('akit', ['list', '--json'], { cwd, timeout: 20000 });
      if (r.code === 0 && r.stdout.trim()) return r.stdout;
      detail = (r.stderr || r.stdout || `akit exited ${r.code}`).trim();
      return null;
    } catch (e) {
      detail = String(e?.message ?? e);
      missing = /not found|no such file|cannot start|ENOENT|program not found/i.test(detail);
      if (!missing) throw new Error(detail);
      return null;
    }
  };
  let stdout = await attempt();
  if (stdout) return stdout;
  // akit list checks out its cached sources with git; a concurrent akit run can fail with a git lock for a moment.
  if (!missing && /exit status 128|index\.lock|Unable to create|cannot lock/i.test(detail)) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    stdout = await attempt();
    if (stdout) return stdout;
  }
  if (!missing) throw new Error(detail);
  try {
    const r = await run('uvx', ['--from', 'federated-agent-kits', 'akit', 'list', '--json'], { cwd, timeout: 60000 });
    if (r.code === 0 && r.stdout.trim()) return r.stdout;
    detail = `${detail}\nuvx: ${(r.stderr || r.stdout || `exited ${r.code}`).trim()}`;
  } catch (e) {
    detail = `${detail}\nuvx: ${String(e?.message ?? e)}`;
  }
  throw new Error(`Cannot run akit list. Install it with: uv tool install federated-agent-kits\n${detail}`.trim());
}

async function akitDoctor(cwd) {
  const tryRun = async (cmd, args) => {
    try {
      const r = await run(cmd, args, { cwd, timeout: 20000 });
      const text = r.stdout.trim();
      if (text.startsWith('{')) {
        try {
          const payload = JSON.parse(text);
          return {
            healthy: payload.healthy !== false,
            findings: (Array.isArray(payload.findings) ? payload.findings : []).map((finding) => ({
              check: String(finding?.check ?? ''),
              what: String(finding?.what ?? ''),
              fix: String(finding?.fix ?? ''),
            })),
            error: null,
          };
        } catch {}
      }
      return { error: (r.stderr || r.stdout || `exited ${r.code}`).trim() };
    } catch (e) {
      const error = String(e?.message ?? e);
      return { error, missing: /not found|no such file|cannot start|ENOENT|program not found/i.test(error) };
    }
  };
  const first = await tryRun('akit', ['doctor', '--json']);
  if (!first.error) return first;
  if (!first.missing) return { healthy: null, findings: [], error: first.error };
  const second = await tryRun('uvx', ['--from', 'federated-agent-kits', 'akit', 'doctor', '--json']);
  if (!second.error) return second;
  return { healthy: null, findings: [], error: `${first.error}\nuvx: ${second.error}` };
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

// Local-only: one watch set per project folder so several panels do not steal each other's watch.
const watchSets = new Map();

function closeWatchSet(set) {
  for (const entry of set.entries.values()) {
    clearTimeout(entry.timer);
    try { entry.watcher.close(); } catch {}
  }
  set.entries.clear();
}

function syncWatches(cwd, root, userManifest) {
  let set = watchSets.get(cwd);
  if (!set) {
    set = { entries: new Map(), lastSeen: Date.now() };
    watchSets.set(cwd, set);
  }
  set.lastSeen = Date.now();
  const targets = [];
  if (root) targets.push([root, '.akit.yaml']);
  if (userManifest) targets.push([dirname(userManifest), basename(userManifest)]);
  const next = new Set();
  for (const [dir, name] of targets) {
    const signature = `${dir}\0${name}`;
    next.add(signature);
    if (set.entries.has(signature)) continue;
    try {
      const entry = { timer: null, watcher: null };
      entry.watcher = watch(dir, (_event, filename) => {
        if (filename && String(filename) !== name) return;
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          entry.timer = null;
          cache.delete(cwd);
          host.emit('akit-changed', { cwd }).catch(() => {});
        }, WATCH_DEBOUNCE_MS);
        entry.timer.unref?.();
      });
      entry.watcher.on('error', () => {
        clearTimeout(entry.timer);
        try { entry.watcher.close(); } catch {}
        set.entries.delete(signature);
      });
      entry.watcher.unref?.();
      set.entries.set(signature, entry);
    } catch {}
  }
  for (const [signature, entry] of set.entries) {
    if (!next.has(signature)) {
      clearTimeout(entry.timer);
      try { entry.watcher.close(); } catch {}
      set.entries.delete(signature);
    }
  }
}

// Short cache and in-flight sharing so polls and watch events do not run akit twice.
const cache = new Map();
const pending = new Map();

// akit list and doctor both run `git checkout` in the shared source cache; running them at once breaks git.
let akitChain = Promise.resolve();
function serialized(task) {
  const next = akitChain.then(task, task);
  akitChain = next.catch(() => {});
  return next;
}

function pruneWatches() {
  const cutoff = Date.now() - WATCH_IDLE_MS;
  for (const [cwd, set] of watchSets) {
    if (set.lastSeen < cutoff) {
      closeWatchSet(set);
      watchSets.delete(cwd);
    }
  }
}

async function collect(cwd) {
  const [root, akit] = await Promise.all([
    worktreeRoot(cwd),
    serialized(async () => {
      const stdout = await akitJson(cwd);
      const doctor = await akitDoctor(cwd);
      return { stdout, doctor };
    }),
  ]);
  const { stdout, doctor } = akit;
  const payload = JSON.parse(stdout);
  const analysis = normalizeList(payload);
  const descriptions = await readDescriptions(analysis.items);
  const rendered = analysis.items.flatMap((item) => item.targets.map((target) => target.path));
  const unmanaged = await scanUnmanaged({ root, home: homedir(), rendered });
  syncWatches(cwd, root, payload.manifests?.user ?? null);
  return { cwd, home: homedir(), analysis, descriptions, unmanaged, doctor };
}

async function inventory(cwd, fresh) {
  if (!cwd || !isAbsolute(cwd)) throw new Error('Missing or invalid folder.');
  const info = await stat(cwd).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`Folder not found: ${cwd}`);
  pruneWatches();
  if (!fresh) {
    const cached = cache.get(cwd);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.body;
  }
  let request = pending.get(cwd);
  if (!request) {
    request = collect(cwd)
      .then((body) => {
        cache.set(cwd, { at: Date.now(), body });
        return body;
      })
      .finally(() => pending.delete(cwd));
    pending.set(cwd, request);
  }
  return request;
}

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

const UPDATE_TIMEOUT = 120000;
let updateJob = null;

async function runUpdate(cwd, scope) {
  const flag = scope === 'global' ? '--global' : '--project';
  let detail = '';
  let missing = false;
  let result = null;
  const attempt = async (cmd, baseArgs) => {
    try {
      const r = await run(cmd, [...baseArgs, 'update', flag, '--json'], { cwd, timeout: UPDATE_TIMEOUT });
      const text = r.stdout.trim();
      if (r.code === 0 && text.startsWith('{')) {
        try {
          result = JSON.parse(text);
          return true;
        } catch {}
      }
      detail = (r.stderr || r.stdout || `akit exited ${r.code}`).trim();
      return false;
    } catch (e) {
      detail = String(e?.message ?? e);
      missing = /not found|no such file|cannot start|ENOENT|program not found/i.test(detail);
      return false;
    }
  };
  let ok = await attempt('akit', []);
  if (!ok && missing) {
    ok = await attempt('uvx', ['--from', 'federated-agent-kits', 'akit']);
    if (!ok && detail) detail = `Cannot run akit update. Install it with: uv tool install federated-agent-kits\n${detail}`.trim();
  } else if (!ok && /exit status 128|index\.lock|Unable to create|cannot lock/i.test(detail)) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    ok = await attempt('akit', []);
  }
  if (!ok) throw new Error(detail || 'akit update failed');
  return {
    changed: Boolean(result?.changed),
    moved: Array.isArray(result?.moved) ? result.moved.length : 0,
  };
}

function runUpdateJob(cwd, scope) {
  serialized(() => runUpdate(cwd, scope))
    .then((result) => {
      cache.clear();
      return host
        .emit('akit-update-done', { cwd, scope, ...result })
        .catch(() => {})
        .then(() => host.emit('akit-changed', { cwd: scope === 'global' ? null : cwd }).catch(() => {}));
    })
    .catch((e) => host.emit('akit-update-error', { cwd, scope, error: String(e?.message ?? e) }).catch(() => {}))
    .finally(() => {
      updateJob = null;
    });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 65536) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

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
    const fresh = url.searchParams.get('fresh') === '1';
    inventory(url.searchParams.get('cwd') ?? '', fresh).then(
      (body) => json(res, 200, body),
      (e) => json(res, 500, { error: String(e?.message ?? e) }),
    );
    return;
  }
  if (url.pathname === '/update' && req.method === 'POST') {
    readBody(req).then(
      (raw) => {
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          json(res, 400, { error: 'Invalid request body.' });
          return;
        }
        const scope = body?.scope === 'global' ? 'global' : body?.scope === 'project' ? 'project' : null;
        if (!scope) {
          json(res, 400, { error: 'Unknown scope.' });
          return;
        }
        const cwd = String(body?.cwd ?? '');
        if (!cwd || !isAbsolute(cwd)) {
          json(res, 400, { error: 'Missing or invalid folder.' });
          return;
        }
        if (updateJob) {
          json(res, 409, { error: 'An update is already running.' });
          return;
        }
        stat(cwd).then(
          (info) => {
            if (!info.isDirectory()) {
              json(res, 400, { error: `Folder not found: ${cwd}` });
              return;
            }
            if (updateJob) {
              json(res, 409, { error: 'An update is already running.' });
              return;
            }
            updateJob = { cwd, scope };
            json(res, 200, { started: true, scope });
            runUpdateJob(cwd, scope);
          },
          () => json(res, 400, { error: `Folder not found: ${cwd}` }),
        );
      },
      () => json(res, 400, { error: 'Invalid request body.' }),
    );
    return;
  }
  json(res, 404, { error: 'not-found' });
});

server.listen(PORT, '127.0.0.1');
