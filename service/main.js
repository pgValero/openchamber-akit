// src/service.js
import { execFile } from "node:child_process";
import { watch } from "node:fs";
import { readFile as readFile2, stat } from "node:fs/promises";
import http from "node:http";
import { homedir } from "node:os";
import { basename as basename2, dirname, isAbsolute } from "node:path";

// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = /* @__PURE__ */ new WeakMap();
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending2 = timers.get(target);
    if (pending2 !== void 0)
      clearTimeout(pending2);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1e3));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;

// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);

// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 6e4;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);

// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 3e4;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 6e4;
var MENTIONS_IDLE_MS = 10 * 6e4;
var ServiceHostError = class extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
};
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== void 0)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === void 0 ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    readLocale: () => call("locale.read", {}).then(({ locale }) => locale),
    opencodePlugin: {
      getOptions: () => call("opencodePlugin.getOptions", {}),
      setOptions: (options, update) => {
        const input = { options };
        if (update?.unset !== void 0)
          input.unset = update.unset;
        if (update?.replace !== void 0)
          input.replace = update.replace;
        return call("opencodePlugin.setOptions", input);
      }
    },
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark }),
    notify: (input) => call("notifications.send", input),
    providerAccounts: {
      list: () => call("providerAccounts.list", {}).then(({ providers }) => providers),
      activate: (input) => call("providerAccounts.activate", input)
    }
  };
};

// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 6e4;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "TOO_MANY_NOTIFICATIONS",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);

// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 6e4;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 6e4;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 6e4;
var TRACKER_PROVIDER_IDLE_MS = 10 * 6e4;
var QUOTA_PROVIDER_IDLE_MS = 10 * 6e4;

// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);

// src/model.js
var KIND_ORDER = ["skills", "rules", "agents"];
var KIND_LABELS = { skills: "Skills", rules: "Rules", agents: "Agents" };
function shortSource(source) {
  if (!source) return "";
  return String(source).split("#")[0].replace(/^https?:\/\//, "").replace(/^ssh:\/\//, "").replace(/^git@([^:]+):/, "$1/").replace(/\.git$/, "").replace(/\/$/, "").replace(/^(github|gitlab|codeberg)\.com\//, "");
}
function scopeLabel(scope) {
  return scope === "user" || scope === "global" ? "global" : "project";
}
function frontmatterDescription(text) {
  if (!text) return null;
  const head = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!head) return null;
  const lines = head[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = /^description:\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    let value = match[1].trim();
    if (/^[>|][+-]?\d*\s*$/.test(value)) {
      const block = [];
      let j = i + 1;
      while (j < lines.length && (/^\s+/.test(lines[j]) || lines[j].trim() === "")) block.push(lines[j++]);
      const filled = block.filter((line) => line.trim() !== "");
      if (!filled.length) return null;
      const indent = Math.min(...filled.map((line) => /^\s*/.exec(line)[0].length));
      const cleaned = block.map((line) => line.slice(Math.min(indent, line.length)).trimEnd());
      const joined = value.startsWith(">") ? cleaned.filter((line) => line.trim() !== "").join(" ") : cleaned.join("\n");
      return joined.trim() || null;
    }
    if (value.startsWith('"') && value.endsWith('"') || value.startsWith("'") && value.endsWith("'"))
      value = value.slice(1, -1);
    return value.trim() || null;
  }
  return null;
}
function joinPath(base, rel) {
  const slash = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  return base.replace(/[\\/]+$/, "") + slash + rel.replace(/^[\\/]+/, "").split("/").join(slash);
}
function partFilePath(kind, resolvedTo, relative) {
  if (!resolvedTo || relative === null || relative === void 0) return null;
  if (kind === "skills") {
    return relative === "." || relative === "" ? joinPath(resolvedTo, "SKILL.md") : joinPath(resolvedTo, joinPath(relative, "SKILL.md"));
  }
  if (kind === "rules" || kind === "agents") {
    return relative === "." || relative === "" ? null : joinPath(resolvedTo, relative);
  }
  return null;
}
function normalizeList(payload) {
  const manifestsRaw = payload?.manifests ?? {};
  const manifests = { project: manifestsRaw.project ?? null, user: manifestsRaw.user ?? null };
  const subscriptions = Array.isArray(payload?.subscriptions) ? payload.subscriptions : [];
  const items = [];
  const seen = /* @__PURE__ */ new Map();
  for (const sub of subscriptions) {
    const scope = scopeLabel(sub.scope);
    const kind = KIND_ORDER.includes(sub.kind) ? sub.kind : sub.kind || "skills";
    const base = {
      kind,
      scope,
      source: sub.source ?? "",
      sourceLabel: shortSource(sub.source ?? ""),
      pin: sub.pin ?? null,
      commit: sub.commit ?? sub.pin ?? null,
      resolvedTo: sub.resolved_to ?? null,
      problem: sub.problem ?? null,
      pullRequest: sub.pull_request ?? null,
      mergesInto: sub.merges_into ?? null
    };
    const parts = Array.isArray(sub.parts) ? sub.parts : [];
    const list = parts.length ? parts : [{ name: sub.rendered_name || sub.name || "(unnamed)", found_as: sub.name || "", relative: null, targets: [] }];
    for (const part of list) {
      const targets = (Array.isArray(part.targets) ? part.targets : []).map((target) => ({
        harness: target.harness ?? "",
        path: target.path ?? "",
        region: target.region ?? null,
        rendered: Boolean(target.rendered)
      }));
      const name = part.name || sub.rendered_name || sub.name || "(unnamed)";
      const foundAs = part.found_as || sub.name || name;
      const relative = part.relative ?? null;
      let key = [kind, scope, base.source, foundAs, name].join("|");
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      if (count > 1) key += `#${count}`;
      const missing = targets.filter((target) => !target.rendered);
      items.push({
        ...base,
        key,
        name,
        foundAs,
        relative,
        targets,
        filePath: partFilePath(kind, base.resolvedTo, relative),
        rendered: targets.length > 0 && missing.length === 0,
        missing,
        harnesses: [...new Set(targets.map((target) => target.harness).filter(Boolean))],
        status: base.problem ? "problem" : targets.length === 0 ? "none" : missing.length ? "missing" : "ok"
      });
    }
  }
  const kinds = KIND_ORDER.map((kind) => ({ kind, label: KIND_LABELS[kind], items: items.filter((item) => item.kind === kind) })).filter((group) => group.items.length);
  const collisions = (Array.isArray(payload?.collisions) ? payload.collisions : []).map((collision) => ({
    kind: collision.kind ?? "",
    name: collision.name ?? "",
    wantedBy: (Array.isArray(collision.wanted_by) ? collision.wanted_by : []).map((entry) => ({
      source: entry.source ?? "",
      sourceLabel: shortSource(entry.source ?? ""),
      scope: scopeLabel(entry.scope),
      line: entry.line ?? null
    }))
  }));
  const harnesses = (Array.isArray(payload?.harnesses) ? payload.harnesses : []).map((harness) => ({
    name: harness.name ?? "",
    known: harness.known !== false,
    detected: Boolean(harness.detected),
    hasMachine: Boolean(harness.has_a_machine),
    kinds: Array.isArray(harness.kinds) ? harness.kinds : [],
    scopes: Array.isArray(harness.scopes) ? harness.scopes.map(scopeLabel) : [],
    sending: harness.sending && typeof harness.sending === "object" ? harness.sending : {}
  })).filter((harness) => harness.detected || harness.scopes.length > 0 || Object.keys(harness.sending).length > 0 || !harness.known);
  const counts = {
    items: items.length,
    project: items.filter((item) => item.scope === "project").length,
    global: items.filter((item) => item.scope === "global").length,
    problems: items.filter((item) => Boolean(item.problem)).length,
    notRendered: items.filter((item) => !item.problem && item.targets.length > 0 && item.missing.length > 0).length,
    collisions: collisions.length
  };
  return { manifests, items, kinds, collisions, harnesses, counts };
}

// src/unmanaged.js
import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
var MAX_DEPTH = 6;
function frontmatterName(text) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text ?? "");
  if (!head) return null;
  for (const line of head[1].split(/\r?\n/)) {
    const match = /^name:\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[1].trim();
    if (value.startsWith('"') && value.endsWith('"') || value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    }
    return value.trim() || null;
  }
  return null;
}
async function readMeta(file) {
  try {
    const text = await readFile(file, "utf8");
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
async function collectSkills(dir, scope, out, depth = 0) {
  const entries = await listDir(dir);
  if (entries.some((entry) => entry.isFile() && entry.name === "SKILL.md")) {
    const file = join(dir, "SKILL.md");
    const meta = await readMeta(file);
    out.push({ kind: "skills", name: meta.name || basename(dir), description: meta.description, file, scope });
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isFile() && depth === 0 && entry.name.endsWith(".md")) {
      const meta = await readMeta(full);
      out.push({ kind: "skills", name: meta.name || entry.name.slice(0, -3), description: meta.description, file: full, scope });
    } else if (entry.isDirectory() && depth < MAX_DEPTH) {
      await collectSkills(full, scope, out, depth + 1);
    }
  }
}
async function collectAgents(dir, scope, out, depth = 0, rel = "") {
  const entries = await listDir(dir);
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isFile() && entry.name.endsWith(".md")) {
      const meta = await readMeta(full);
      out.push({ kind: "agents", name: meta.name || relPath.slice(0, -3), description: meta.description, file: full, scope });
    } else if (entry.isDirectory() && depth < MAX_DEPTH) {
      await collectAgents(full, scope, out, depth + 1, relPath);
    }
  }
}
async function scanUnmanaged({ root, home, rendered = [] }) {
  const found = [];
  const sources = [
    ["skills", join(root, ".opencode", "skills"), "project"],
    ["skills", join(root, ".claude", "skills"), "project"],
    ["skills", join(root, ".agents", "skills"), "project"],
    ["skills", join(root, ".codex", "skills"), "project"],
    ["skills", join(root, ".cursor", "skills"), "project"],
    ["skills", join(root, ".github", "skills"), "project"],
    ["skills", join(home, ".config", "opencode", "skills"), "global"],
    ["skills", join(home, ".claude", "skills"), "global"],
    ["skills", join(home, ".agents", "skills"), "global"],
    ["skills", join(home, ".codex", "skills"), "global"],
    ["skills", join(home, ".cursor", "skills"), "global"],
    ["skills", join(home, ".copilot", "skills"), "global"],
    ["agents", join(root, ".opencode", "agents"), "project"],
    ["agents", join(home, ".config", "opencode", "agents"), "global"]
  ];
  for (const [kind, dir, scope] of sources) {
    if (kind === "skills") await collectSkills(dir, scope, found);
    else await collectAgents(dir, scope, found);
  }
  const renderedPaths = rendered.filter(Boolean).map((path) => resolve(path));
  const isRendered = (file) => renderedPaths.some((path) => file === path || file.startsWith(path + sep));
  const seen = /* @__PURE__ */ new Set();
  const items = [];
  for (const entry of found) {
    const file = resolve(entry.file);
    if (isRendered(file)) continue;
    let real = file;
    try {
      real = await realpath(file);
    } catch {
    }
    if (seen.has(real)) continue;
    seen.add(real);
    items.push({
      key: `unmanaged|${entry.kind}|${entry.scope}|${file}`,
      kind: entry.kind,
      name: entry.name,
      scope: entry.scope,
      path: file,
      description: entry.description ?? null
    });
  }
  const order = { skills: 0, agents: 1 };
  items.sort(
    (a, b) => order[a.kind] - order[b.kind] || (a.scope === b.scope ? 0 : a.scope === "project" ? -1 : 1) || a.name.localeCompare(b.name)
  );
  return items;
}

// src/service.js
var PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!PORT || !TOKEN) {
  console.error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required");
  process.exit(1);
}
var host = createServiceHost({ env: process.env });
var MAX_OUTPUT = 20 * 1024 * 1024;
var CACHE_MS = 2e3;
var WATCH_DEBOUNCE_MS = 250;
var WATCH_IDLE_MS = 10 * 60 * 1e3;
function run(cmd, args, { cwd, timeout }) {
  return new Promise((resolve2, reject) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: MAX_OUTPUT, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error && typeof error.code === "string") {
        reject(error);
        return;
      }
      resolve2({
        code: error ? Number.isInteger(error.code) ? error.code : 1 : 0,
        stdout: String(stdout ?? ""),
        stderr: String(stderr || error?.message || "")
      });
    });
  });
}
async function akitJson(cwd) {
  let detail = "";
  let missing = false;
  const attempt = async () => {
    try {
      const r = await run("akit", ["list", "--json"], { cwd, timeout: 2e4 });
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
  if (!missing && /exit status 128|index\.lock|Unable to create|cannot lock/i.test(detail)) {
    await new Promise((resolve2) => setTimeout(resolve2, 300));
    stdout = await attempt();
    if (stdout) return stdout;
  }
  if (!missing) throw new Error(detail);
  try {
    const r = await run("uvx", ["--from", "federated-agent-kits", "akit", "list", "--json"], { cwd, timeout: 6e4 });
    if (r.code === 0 && r.stdout.trim()) return r.stdout;
    detail = `${detail}
uvx: ${(r.stderr || r.stdout || `exited ${r.code}`).trim()}`;
  } catch (e) {
    detail = `${detail}
uvx: ${String(e?.message ?? e)}`;
  }
  throw new Error(`Cannot run akit list. Install it with: uv tool install federated-agent-kits
${detail}`.trim());
}
async function akitDoctor(cwd) {
  const tryRun = async (cmd, args) => {
    try {
      const r = await run(cmd, args, { cwd, timeout: 2e4 });
      const text = r.stdout.trim();
      if (text.startsWith("{")) {
        try {
          const payload = JSON.parse(text);
          return {
            healthy: payload.healthy !== false,
            findings: (Array.isArray(payload.findings) ? payload.findings : []).map((finding) => ({
              check: String(finding?.check ?? ""),
              what: String(finding?.what ?? ""),
              fix: String(finding?.fix ?? "")
            })),
            error: null
          };
        } catch {
        }
      }
      return { error: (r.stderr || r.stdout || `exited ${r.code}`).trim() };
    } catch (e) {
      const error = String(e?.message ?? e);
      return { error, missing: /not found|no such file|cannot start|ENOENT|program not found/i.test(error) };
    }
  };
  const first = await tryRun("akit", ["doctor", "--json"]);
  if (!first.error) return first;
  if (!first.missing) return { healthy: null, findings: [], error: first.error };
  const second = await tryRun("uvx", ["--from", "federated-agent-kits", "akit", "doctor", "--json"]);
  if (!second.error) return second;
  return { healthy: null, findings: [], error: `${first.error}
uvx: ${second.error}` };
}
async function worktreeRoot(cwd) {
  try {
    const r = await run("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 5e3 });
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  } catch {
  }
  return cwd;
}
async function readDescriptions(items) {
  const out = {};
  const seen = /* @__PURE__ */ new Set();
  await Promise.all(
    items.map(async (item) => {
      if (!item.filePath || seen.has(item.filePath)) return;
      seen.add(item.filePath);
      try {
        out[item.filePath] = frontmatterDescription(await readFile2(item.filePath, "utf8"));
      } catch {
        out[item.filePath] = null;
      }
    })
  );
  return out;
}
var watchSets = /* @__PURE__ */ new Map();
function closeWatchSet(set) {
  for (const entry of set.entries.values()) {
    clearTimeout(entry.timer);
    try {
      entry.watcher.close();
    } catch {
    }
  }
  set.entries.clear();
}
function syncWatches(cwd, root, userManifest) {
  let set = watchSets.get(cwd);
  if (!set) {
    set = { entries: /* @__PURE__ */ new Map(), lastSeen: Date.now() };
    watchSets.set(cwd, set);
  }
  set.lastSeen = Date.now();
  const targets = [];
  if (root) targets.push([root, ".akit.yaml"]);
  if (userManifest) targets.push([dirname(userManifest), basename2(userManifest)]);
  const next = /* @__PURE__ */ new Set();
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
          host.emit("akit-changed", { cwd }).catch(() => {
          });
        }, WATCH_DEBOUNCE_MS);
        entry.timer.unref?.();
      });
      entry.watcher.on("error", () => {
        clearTimeout(entry.timer);
        try {
          entry.watcher.close();
        } catch {
        }
        set.entries.delete(signature);
      });
      entry.watcher.unref?.();
      set.entries.set(signature, entry);
    } catch {
    }
  }
  for (const [signature, entry] of set.entries) {
    if (!next.has(signature)) {
      clearTimeout(entry.timer);
      try {
        entry.watcher.close();
      } catch {
      }
      set.entries.delete(signature);
    }
  }
}
var cache = /* @__PURE__ */ new Map();
var pending = /* @__PURE__ */ new Map();
var akitChain = Promise.resolve();
function serialized(task) {
  const next = akitChain.then(task, task);
  akitChain = next.catch(() => {
  });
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
      const stdout2 = await akitJson(cwd);
      const doctor2 = await akitDoctor(cwd);
      return { stdout: stdout2, doctor: doctor2 };
    })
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
  if (!cwd || !isAbsolute(cwd)) throw new Error("Missing or invalid folder.");
  const info = await stat(cwd).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`Folder not found: ${cwd}`);
  pruneWatches();
  if (!fresh) {
    const cached = cache.get(cwd);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.body;
  }
  let request = pending.get(cwd);
  if (!request) {
    request = collect(cwd).then((body) => {
      cache.set(cwd, { at: Date.now(), body });
      return body;
    }).finally(() => pending.delete(cwd));
    pending.set(cwd, request);
  }
  return request;
}
var json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
};
var UPDATE_TIMEOUT = 12e4;
var updateJob = null;
async function runUpdate(cwd, scope) {
  const flag = scope === "global" ? "--global" : "--project";
  let detail = "";
  let missing = false;
  let result = null;
  const attempt = async (cmd, baseArgs) => {
    try {
      const r = await run(cmd, [...baseArgs, "update", flag, "--json"], { cwd, timeout: UPDATE_TIMEOUT });
      const text = r.stdout.trim();
      if (r.code === 0 && text.startsWith("{")) {
        try {
          result = JSON.parse(text);
          return true;
        } catch {
        }
      }
      detail = (r.stderr || r.stdout || `akit exited ${r.code}`).trim();
      return false;
    } catch (e) {
      detail = String(e?.message ?? e);
      missing = /not found|no such file|cannot start|ENOENT|program not found/i.test(detail);
      return false;
    }
  };
  let ok = await attempt("akit", []);
  if (!ok && missing) {
    ok = await attempt("uvx", ["--from", "federated-agent-kits", "akit"]);
    if (!ok && detail) detail = `Cannot run akit update. Install it with: uv tool install federated-agent-kits
${detail}`.trim();
  } else if (!ok && /exit status 128|index\.lock|Unable to create|cannot lock/i.test(detail)) {
    await new Promise((resolve2) => setTimeout(resolve2, 300));
    ok = await attempt("akit", []);
  }
  if (!ok) throw new Error(detail || "akit update failed");
  return {
    changed: Boolean(result?.changed),
    moved: Array.isArray(result?.moved) ? result.moved.length : 0
  };
}
function runUpdateJob(cwd, scope) {
  serialized(() => runUpdate(cwd, scope)).then((result) => {
    cache.clear();
    return host.emit("akit-update-done", { cwd, scope, ...result }).catch(() => {
    }).then(() => host.emit("akit-changed", { cwd: scope === "global" ? null : cwd }).catch(() => {
    }));
  }).catch((e) => host.emit("akit-update-error", { cwd, scope, error: String(e?.message ?? e) }).catch(() => {
  })).finally(() => {
    updateJob = null;
  });
}
function readBody(req) {
  return new Promise((resolve2, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 65536) {
        reject(new Error("Request body too large."));
        req.destroy();
      }
    });
    req.on("end", () => resolve2(data));
    req.on("error", reject);
  });
}
var server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    json(res, 401, { error: "unauthorized" });
    return;
  }
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/health") {
    json(res, 200, { ok: true });
    return;
  }
  if (url.pathname === "/inventory" && req.method === "GET") {
    const fresh = url.searchParams.get("fresh") === "1";
    inventory(url.searchParams.get("cwd") ?? "", fresh).then(
      (body) => json(res, 200, body),
      (e) => json(res, 500, { error: String(e?.message ?? e) })
    );
    return;
  }
  if (url.pathname === "/update" && req.method === "POST") {
    readBody(req).then(
      (raw) => {
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          json(res, 400, { error: "Invalid request body." });
          return;
        }
        const scope = body?.scope === "global" ? "global" : body?.scope === "project" ? "project" : null;
        if (!scope) {
          json(res, 400, { error: "Unknown scope." });
          return;
        }
        const cwd = String(body?.cwd ?? "");
        if (!cwd || !isAbsolute(cwd)) {
          json(res, 400, { error: "Missing or invalid folder." });
          return;
        }
        if (updateJob) {
          json(res, 409, { error: "An update is already running." });
          return;
        }
        stat(cwd).then(
          (info) => {
            if (!info.isDirectory()) {
              json(res, 400, { error: `Folder not found: ${cwd}` });
              return;
            }
            if (updateJob) {
              json(res, 409, { error: "An update is already running." });
              return;
            }
            updateJob = { cwd, scope };
            json(res, 200, { started: true, scope });
            runUpdateJob(cwd, scope);
          },
          () => json(res, 400, { error: `Folder not found: ${cwd}` })
        );
      },
      () => json(res, 400, { error: "Invalid request body." })
    );
    return;
  }
  json(res, 404, { error: "not-found" });
});
server.listen(PORT, "127.0.0.1");
