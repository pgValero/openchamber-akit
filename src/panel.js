import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import skillIcon from '../assets/skill.svg';
import ruleIcon from '../assets/rule.svg';
import agentIcon from '../assets/agent.svg';
import harnessIcon from '../assets/harness.svg';
import akitIcon from '../icon.svg';

// akit list can take minutes through uvx; the service allows it 300 s.
const host = connectHost({ requestTimeoutMs: 330000 });
const root = document.querySelector('#root');
const INSTALL_COMMAND = 'uv tool install federated-agent-kits';
const KIND_STYLES = {
  skills: { icon: skillIcon, color: 'var(--oc-info)' },
  rules: { icon: ruleIcon, color: 'var(--oc-warning)' },
  agents: { icon: agentIcon, color: 'var(--oc-success)' },
  harnesses: { icon: harnessIcon, color: 'var(--oc-primary)' },
  unmanaged: { icon: akitIcon, color: 'var(--oc-muted)' },
  doctor: { icon: ruleIcon, color: 'var(--oc-error)' },
};

let cwd = null;
let home = '';
let data = null;
let error = null;
let loading = false;
let queued = false;
let queuedFresh = false;
let token = 0;
let query = '';
let problemsOnly = false;
const scopeFilter = { project: true, global: true };
let prefsLoaded = false;
let saveTimer = null;
const updating = { project: false, global: false };
const updateTimers = {};
const collapsedGroups = new Set();
const expandedByCwd = new Map();

function scheduleSave() {
  if (!prefsLoaded) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const expanded = {};
    for (const [directory, set] of expandedByCwd) {
      if (set.size) expanded[directory] = [...set];
    }
    host.storage.set('prefs', { expanded, collapsed: [...collapsedGroups] }).catch(() => {});
  }, 300);
}

host.storage
  .get('prefs')
  .then((prefs) => {
    if (prefs && typeof prefs === 'object') {
      if (prefs.expanded && typeof prefs.expanded === 'object') {
        for (const [directory, keys] of Object.entries(prefs.expanded)) {
          if (Array.isArray(keys)) expandedByCwd.set(directory, new Set(keys.filter((key) => typeof key === 'string')));
        }
      }
      if (Array.isArray(prefs.collapsed)) {
        for (const key of prefs.collapsed) if (typeof key === 'string') collapsedGroups.add(key);
      }
    }
    prefsLoaded = true;
    render();
  })
  .catch(() => {
    prefsLoaded = true;
  });

root.innerHTML = `
  <div class="akit-panel">
    <div class="loc">
      <span class="cwd"></span>
      <span class="summary">
        <button class="toggle count-toggle" type="button" data-scope="project" aria-pressed="true" title="Show project kits">0 project</button>
        <button class="toggle count-toggle" type="button" data-scope="global" aria-pressed="true" title="Show global kits">0 global</button>
      </span>
      <button class="icon-btn action-refresh" type="button" data-refresh title="Refresh" aria-label="Refresh"><span class="glyph">↻</span></button>
    </div>
    <div class="filters">
      <input class="search" type="search" placeholder="Filter by name, source or content" aria-label="Filter kits by name, source or content" />
      <button class="toggle" type="button" data-problems aria-pressed="false" title="Show only problems and unrendered targets">Problems</button>
      <button class="toggle glyph-toggle" type="button" data-collapse-all title="Collapse all groups" aria-label="Collapse or expand all groups">▲</button>
    </div>
    <div class="scroll"></div>
    <div class="footer" hidden></div>
    <div class="actions">
      <button class="toggle action-btn" type="button" data-update="project" title="Run akit update --project"><span class="glyph">↻</span><span class="label">Update project</span></button>
      <button class="toggle action-btn" type="button" data-update="global" title="Run akit update --global"><span class="glyph">↻</span><span class="label">Update global</span></button>
    </div>
    <div class="viewer" hidden role="dialog" aria-modal="true" aria-label="File preview">
      <div class="viewer-head">
        <span class="viewer-path"></span>
        <button class="copy" type="button" data-viewer-copy title="Copy file" aria-label="Copy file">copy</button>
        <button class="icon-btn viewer-close" type="button" data-viewer-close title="Close" aria-label="Close">×</button>
      </div>
      <pre class="viewer-code"></pre>
    </div>
  </div>`;

const ui = {
  refresh: root.querySelector('[data-refresh]'),
  cwd: root.querySelector('.cwd'),
  summary: root.querySelector('.summary'),
  scope: {
    project: root.querySelector('[data-scope="project"]'),
    global: root.querySelector('[data-scope="global"]'),
  },
  search: root.querySelector('.search'),
  problems: root.querySelector('[data-problems]'),
  collapseAll: root.querySelector('[data-collapse-all]'),
  update: {
    project: root.querySelector('[data-update="project"]'),
    global: root.querySelector('[data-update="global"]'),
  },
  scroll: root.querySelector('.scroll'),
  footer: root.querySelector('.footer'),
  viewer: root.querySelector('.viewer'),
  viewerPath: root.querySelector('.viewer-path'),
  viewerCode: root.querySelector('.viewer-code'),
  viewerCopy: root.querySelector('[data-viewer-copy]'),
  viewerClose: root.querySelector('[data-viewer-close]'),
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(svg, color) {
  const span = el('span', 'icon');
  if (color) span.style.color = color;
  span.innerHTML = svg;
  return span;
}

function copyText(text, message) {
  host
    .writeClipboard(String(text))
    .then(() => host.toast({ kind: 'success', message }))
    .catch((e) => host.toast({ kind: 'error', message: String(e?.message ?? e) }));
}

function copyAction(value, message, label = 'copy', title = 'Copy') {
  const button = el('button', 'copy', label);
  button.type = 'button';
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('click', () => copyText(value, message));
  return button;
}

let viewerPath = '';

function openViewer(path, name) {
  viewerPath = path;
  ui.viewerPath.textContent = path;
  ui.viewerPath.title = path;
  ui.viewerCode.textContent = 'Loading…';
  ui.viewer.dataset.loaded = '';
  ui.viewer.setAttribute('aria-label', `File preview: ${name || path}`);
  ui.viewer.hidden = false;
  ui.viewerClose.focus();
  host
    .serviceRequest({ method: 'GET', path: '/file', query: { path } })
    .then((result) => {
      if (viewerPath !== path) return;
      let body;
      try {
        body = JSON.parse(result.body);
      } catch {
        throw new Error(`Unexpected answer (HTTP ${result.status}).`);
      }
      if (result.status !== 200 || body.error) throw new Error(body.error || `HTTP ${result.status}`);
      if (viewerPath !== path) return;
      ui.viewerCode.textContent = body.content ?? '';
      ui.viewer.dataset.loaded = '1';
    })
    .catch((e) => {
      if (viewerPath !== path) return;
      ui.viewerCode.textContent = String(e?.message ?? e);
    });
}

function closeViewer() {
  viewerPath = '';
  ui.viewer.hidden = true;
  ui.viewer.dataset.loaded = '';
  ui.viewerCode.textContent = '';
}

function openButton(path, name, disabledTitle = '') {
  const button = el('button', 'item-open', '↗');
  button.type = 'button';
  if (path && !disabledTitle) {
    button.title = `Open ${path}`;
    button.setAttribute('aria-label', `Open ${name} file`);
    button.addEventListener('click', () => openViewer(path, name));
  } else {
    button.disabled = true;
    button.title = disabledTitle || 'No source file';
    button.setAttribute('aria-label', button.title);
  }
  return button;
}

function kv(label, value, { wrap = false, color = '', copy = null, link = null } = {}) {
  const row = el('div', 'kv');
  row.append(el('span', 'kv-label', label));
  let val;
  if (link) {
    val = el('button', `kv-value link${wrap ? ' wrap' : ''}`, value);
    val.type = 'button';
    val.title = link.title || value;
    val.addEventListener('click', () => {
      host.openUrl(link.href).catch((e) => host.toast({ kind: 'error', message: String(e?.message ?? e) }));
    });
  } else {
    val = el('span', `kv-value${wrap ? ' wrap' : ''}`, value);
    if (!wrap) val.title = value;
  }
  if (color) val.style.color = color;
  row.append(val);
  if (copy) row.append(copyAction(copy.value, copy.message, 'copy', copy.title));
  return row;
}

function sourceUrl(source) {
  const raw = String(source ?? '').trim().split('#')[0].replace(/\.git$/, '');
  return /^https?:\/\//i.test(raw) ? raw : null;
}

function shortCwd(path) {
  if (!path) return '';
  if (!home) return path;
  if (path === home) return '~';
  if (path.startsWith(home + '/') || path.startsWith(home + '\\')) return '~' + path.slice(home.length);
  return path;
}

function expandedSet() {
  const key = cwd ?? '';
  let set = expandedByCwd.get(key);
  if (!set) {
    set = new Set();
    expandedByCwd.set(key, set);
  }
  return set;
}

function updateBadge() {
  const c = data?.analysis?.counts;
  const count = c ? c.problems + c.collisions + c.notRendered : 0;
  host.setBadge(count > 0 ? count : null).catch(() => {});
}

function syncFilterControls() {
  ui.search.value = query;
  ui.problems.setAttribute('aria-pressed', String(problemsOnly));
}

function load(fresh = false) {
  if (!cwd) return;
  if (loading) {
    queued = true;
    queuedFresh = queuedFresh || fresh;
    return;
  }
  loading = true;
  ui.refresh.classList.add('busy');
  const myCwd = cwd;
  const myToken = ++token;
  render();
  const fetchInventory = async () => {
    for (let attempt = 0; ; attempt++) {
      const result = await host.serviceRequest({
        method: 'GET',
        path: '/inventory',
        query: fresh && attempt === 0 ? { cwd: myCwd, fresh: '1' } : { cwd: myCwd },
      });
      let body;
      try {
        body = JSON.parse(result.body);
      } catch {
        throw new Error(`Unexpected service answer (HTTP ${result.status}).`);
      }
      if (result.status === 200 && body.pending && myToken === token) continue;
      return { status: result.status, body };
    }
  };
  fetchInventory()
    .then(({ status, body }) => {
      if (myToken !== token || myCwd !== cwd) return;
      if (status !== 200 || body.error) throw new Error(body.error || `HTTP ${status}`);
      data = {
        analysis: body.analysis,
        descriptions: body.descriptions ?? {},
        contents: body.contents ?? {},
        unmanaged: body.unmanaged ?? [],
        doctor: body.doctor ?? { healthy: null, findings: [], error: null },
      };
      home = body.home ?? home;
      error = null;
    })
    .catch((e) => {
      if (myToken !== token || myCwd !== cwd) return;
      error = String(e?.message ?? e);
    })
    .finally(() => {
      if (myToken !== token || myCwd !== cwd) return;
      loading = false;
      ui.refresh.classList.remove('busy');
      updateBadge();
      render();
      if (queued) {
        const nextFresh = queuedFresh;
        queued = false;
        queuedFresh = false;
        load(nextFresh);
      }
    });
}

function setCwd(next) {
  next = next || null;
  if (next === cwd) return;
  cwd = next;
  token++;
  data = null;
  error = null;
  loading = false;
  queued = false;
  queuedFresh = false;
  query = '';
  problemsOnly = false;
  ui.refresh.classList.remove('busy');
  syncFilterControls();
  updateBadge();
  render();
  if (cwd) load(true);
}

ui.refresh.addEventListener('click', () => load(true));
ui.viewerClose.addEventListener('click', closeViewer);
ui.viewerCopy.addEventListener('click', () => {
  if (ui.viewer.dataset.loaded !== '1') return;
  copyText(ui.viewerCode.textContent ?? '', 'File copied');
});

ui.search.addEventListener('input', () => {
  query = ui.search.value.trim().toLowerCase();
  render();
});

ui.problems.addEventListener('click', () => {
  problemsOnly = !problemsOnly;
  ui.problems.setAttribute('aria-pressed', String(problemsOnly));
  render();
});

for (const [scope, button] of Object.entries(ui.scope)) {
  button.addEventListener('click', () => {
    const other = scope === 'project' ? 'global' : 'project';
    if (scopeFilter[scope] && !scopeFilter[other]) return;
    scopeFilter[scope] = !scopeFilter[scope];
    render();
  });
}

function clearUpdateTimer(scope) {
  clearTimeout(updateTimers[scope]);
  delete updateTimers[scope];
}

function startUpdate(scope) {
  if (!cwd || updating.project || updating.global) return;
  updating[scope] = true;
  updateTimers[scope] = setTimeout(() => {
    delete updateTimers[scope];
    if (!updating[scope]) return;
    updating[scope] = false;
    host.toast({ kind: 'error', message: 'Update timed out.' }).catch(() => {});
    render();
    if (cwd) load(true);
  }, 150000);
  render();
  host
    .serviceRequest({ method: 'POST', path: '/update', body: JSON.stringify({ cwd, scope }) })
    .then((result) => {
      let body = null;
      try {
        body = JSON.parse(result.body);
      } catch {}
      if (result.status !== 200 || body?.error) throw new Error(body?.error || `HTTP ${result.status}`);
    })
    .catch((e) => {
      clearUpdateTimer(scope);
      updating[scope] = false;
      const first = String(e?.message ?? e).split('\n')[0];
      host.toast({ kind: 'error', message: `Update failed: ${first}` }).catch(() => {});
      render();
    });
}

for (const [scope, button] of Object.entries(ui.update)) {
  button.addEventListener('click', () => startUpdate(scope));
}

ui.collapseAll.addEventListener('click', () => {
  const keys = visibleGroupKeys();
  if (!keys.length) return;
  const allCollapsed = keys.every((key) => collapsedGroups.has(key));
  for (const key of keys) {
    if (allCollapsed) collapsedGroups.delete(key);
    else collapsedGroups.add(key);
  }
  scheduleSave();
  render();
});

document.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'Escape' && !ui.viewer.hidden) {
    event.preventDefault();
    closeViewer();
    return;
  }
  const target = event.target;
  const typing =
    target instanceof HTMLElement &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
  if (event.key === '/' && !typing) {
    event.preventDefault();
    ui.search.focus();
    ui.search.select();
    return;
  }
  if (event.key === 'Escape' && query && (!typing || target === ui.search)) {
    query = '';
    ui.search.value = '';
    ui.search.blur();
    render();
  }
});

function scopeMatches(item) {
  return scopeFilter[item.scope] !== false;
}

function itemMatches(item, a) {
  if (!scopeMatches(item)) return false;
  if (problemsOnly && item.status !== 'problem' && item.status !== 'missing') return false;
  if (!query) return true;
  const content = item.filePath ? data?.contents?.[item.filePath] : null;
  if (content && String(content).toLowerCase().includes(query)) return true;
  return [item.name, item.foundAs, item.source, item.sourceLabel].some((value) =>
    String(value ?? '').toLowerCase().includes(query),
  );
}

function unmanagedMatches(item) {
  if (!scopeMatches(item)) return false;
  if (problemsOnly) return false;
  if (!query) return true;
  const content = data?.contents?.[item.path];
  if (content && String(content).toLowerCase().includes(query)) return true;
  return [item.name, item.path].some((value) => String(value ?? '').toLowerCase().includes(query));
}

function unmanagedView(item) {
  const expanded = expandedSet();
  const open = expanded.has(item.key);
  const style = KIND_STYLES[item.kind] ?? KIND_STYLES.skills;
  const wrap = el('div', `item${open ? ' open' : ''}`);
  const head = el('button', 'item-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(open));
  head.append(el('span', 'caret', open ? '▾' : '▸'));
  const kindIcon = icon(style.icon, style.color);
  kindIcon.title = item.kind === 'agents' ? 'Agent' : 'Skill';
  head.append(kindIcon);
  head.append(el('span', 'item-name', item.name));
  head.append(el('span', `scope${item.scope === 'project' ? ' project' : ''}`, item.scope));
  head.addEventListener('click', () => {
    if (expanded.has(item.key)) expanded.delete(item.key);
    else expanded.add(item.key);
    scheduleSave();
    render();
  });
  wrap.append(head);

  if (open && item.description) wrap.append(el('div', 'desc', item.description));
  if (open) {
    const detail = el('div', 'detail');
    detail.append(kv('kind', item.kind === 'agents' ? 'agent' : 'skill'));
    const pathRow = kv('path', item.path, {
      copy: { value: item.path, message: 'Path copied', title: 'Copy path' },
    });
    pathRow.append(openButton(item.path, item.name));
    detail.append(pathRow);
    wrap.append(detail);
  }
  return wrap;
}

function itemView(item, a) {
  const expanded = expandedSet();
  const open = expanded.has(item.key);
  const style = KIND_STYLES[item.kind];
  const desc = item.filePath ? a.descriptions?.[item.filePath] ?? null : null;
  const harnessText = item.harnesses.length ? item.harnesses.join(', ') : 'no harness';
  const status =
    item.status === 'ok'
      ? { glyph: '✓', cls: 'ok', tip: `Rendered for ${harnessText}` }
      : item.status === 'missing'
        ? { glyph: '!', cls: 'warn', tip: `Not rendered for ${item.missing.map((m) => m.harness).join(', ')}` }
        : item.status === 'problem'
          ? { glyph: '!', cls: 'err', tip: 'Problem' }
          : { glyph: '–', cls: 'dim', tip: 'No harness targets' };

  const wrap = el('div', `item${open ? ' open' : ''}`);
  const head = el('button', 'item-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(open));
  head.append(el('span', 'caret', open ? '▾' : '▸'));
  head.append(icon(style.icon, style.color));
  head.append(el('span', 'item-name', item.name));
  head.append(el('span', `scope${item.scope === 'project' ? ' project' : ''}`, item.scope));
  const state = el('span', `state ${status.cls}`, status.glyph);
  state.title = status.tip;
  head.append(state);
  head.addEventListener('click', () => {
    if (expanded.has(item.key)) expanded.delete(item.key);
    else expanded.add(item.key);
    scheduleSave();
    render();
  });
  wrap.append(head);

  if (open && desc) wrap.append(el('div', 'desc', desc));

  if (open) {
    const detail = el('div', 'detail');
    if (item.foundAs && item.foundAs !== item.name) detail.append(kv('source id', item.foundAs));
    const url = sourceUrl(item.source);
    detail.append(
      kv('source', item.source || '(unknown)', {
        copy: item.source ? { value: item.source, message: 'Source copied', title: 'Copy source' } : null,
        link: url ? { href: url, title: `Open ${url}` } : null,
      }),
    );
    if (item.commit) {
      const extra = [item.pullRequest ? `PR #${item.pullRequest}` : null, item.mergesInto ? `→ ${item.mergesInto}` : null]
        .filter(Boolean)
        .join(' ');
      detail.append(
        kv('commit', `${String(item.commit).slice(0, 7)}${extra ? ` · ${extra}` : ''}`, {
          copy: { value: item.commit, message: 'Commit copied', title: 'Copy full commit' },
        }),
      );
    }
    if (item.relative) detail.append(kv('part', item.relative));
    for (const target of item.targets) {
      const row = el('div', 'kv');
      row.append(el('span', 'kv-label', 'target'));
      const val = el('span', 'kv-value target');
      const text = target.region ? `${target.path} · ${target.region}` : target.path;
      row.title = text;
      val.append(el('span', 'target-harness', target.harness || '?'));
      const path = el('button', 'target-path', target.path);
      path.type = 'button';
      path.title = `${text}\nClick to copy path`;
      path.addEventListener('click', () => copyText(target.path, 'Path copied'));
      val.append(path);
      val.append(openButton(target.path, `${item.name} for ${target.harness || 'harness'}`, target.rendered ? '' : 'Not rendered'));
      val.append(el('span', `target-state ${target.rendered ? 'ok' : 'warn'}`, target.rendered ? 'rendered' : 'missing'));
      row.append(val);
      detail.append(row);
    }
    if (!item.targets.length) detail.append(el('div', 'note', 'No harness targets for this subscription.'));
    if (item.problem) detail.append(el('div', 'problem', item.problem));
    wrap.append(detail);
  }
  return wrap;
}

function empty(message, hint = '') {
  const box = el('div', 'empty');
  box.append(el('div', '', message));
  if (hint) box.append(el('div', 'hint', hint));
  return box;
}

function errorBox(message) {
  const box = el('div', 'banner err error-box');
  box.append(el('div', 'strong', 'akit list failed'));
  box.append(el('div', 'hint', message.slice(0, 2000)));
  if (/Cannot run akit list/.test(message)) {
    box.append(copyAction(INSTALL_COMMAND, 'Command copied', 'Copy install command', `Copy ${INSTALL_COMMAND}`));
  }
  return box;
}

function summaryState() {
  const counts = data?.analysis?.counts;
  if (!counts) return { text: '', severe: false, total: 0 };
  const parts = [];
  if (counts.problems) parts.push(`${counts.problems} problem${counts.problems === 1 ? '' : 's'}`);
  if (counts.notRendered) parts.push(`${counts.notRendered} not rendered`);
  if (counts.collisions) parts.push(`${counts.collisions} collision${counts.collisions === 1 ? '' : 's'}`);
  return {
    text: parts.join(' · '),
    severe: counts.problems > 0 || counts.collisions > 0,
    total: counts.problems + counts.notRendered + counts.collisions,
  };
}

function visibleGroupKeys() {
  const a = data?.analysis;
  if (!a) return [];
  const keys = [];
  for (const group of a.kinds) {
    if (group.items.some((item) => itemMatches(item, a))) keys.push(group.kind);
  }
  if ((data.unmanaged ?? []).some(unmanagedMatches)) keys.push('unmanaged');
  if ((data.doctor?.findings ?? []).length || summaryState().text) keys.push('doctor');
  return keys;
}

function render() {
  const a = data?.analysis;
  const counts = a?.counts;
  const filtering = Boolean(query) || problemsOnly;

  ui.cwd.textContent = cwd ? shortCwd(cwd) : 'No folder';
  ui.cwd.title = cwd ?? '';
  ui.summary.hidden = !counts?.items;
  ui.scope.project.textContent = `${counts?.project ?? 0} project`;
  ui.scope.global.textContent = `${counts?.global ?? 0} global`;
  ui.scope.project.setAttribute('aria-pressed', String(scopeFilter.project));
  ui.scope.global.setAttribute('aria-pressed', String(scopeFilter.global));
  ui.refresh.classList.toggle('busy', loading);

  const rows = [];
  const findings = a ? data.doctor?.findings ?? [] : [];
  const summary = a ? summaryState() : { text: '', severe: false, total: 0 };

  if (a && error) rows.push(errorBox(error));

  if (!cwd) {
    rows.push(empty('No folder for this space.'));
  } else if (loading && !a && !error) {
    rows.push(empty('Loading akit inventory…'));
  } else if (error && !a) {
    rows.push(errorBox(error));
  } else if (a) {
    if (!a.items.length) {
      if (!a.manifests.project && !a.manifests.user) {
        rows.push(empty('No akit manifests here.', 'No .akit.yaml in this project and no global manifest.yaml.'));
      } else {
        const found = [a.manifests.project ? '.akit.yaml' : null, a.manifests.user ? 'global manifest.yaml' : null]
          .filter(Boolean)
          .join(' + ');
        rows.push(empty('No subscriptions.', `${found} found, but nothing is subscribed.`));
      }
    }
    let shown = 0;
    for (const group of a.kinds) {
      const items = group.items.filter((item) => itemMatches(item, a));
      if (!items.length) continue;
      shown += items.length;
      const collapsed = !filtering && collapsedGroups.has(group.kind);
      const style = KIND_STYLES[group.kind];
      const header = el('button', 'group');
      header.type = 'button';
      header.setAttribute('aria-expanded', String(!collapsed));
      header.style.setProperty('--kind', style.color);
      header.append(icon(style.icon, style.color));
      header.append(el('span', 'group-label', group.label.toUpperCase()));
      header.append(el('span', 'group-count', String(items.length)));
      header.append(el('span', 'group-caret', collapsed ? '▸' : '▾'));
      if (filtering) header.title = 'Clear the filter to collapse groups';
      header.addEventListener('click', () => {
        if (filtering) return;
        if (collapsedGroups.has(group.kind)) collapsedGroups.delete(group.kind);
        else collapsedGroups.add(group.kind);
        scheduleSave();
        render();
      });
      rows.push(header);
      if (!collapsed) {
        for (const item of items) rows.push(itemView(item, a));
      }
    }
    const unmanagedAll = data.unmanaged ?? [];
    const unmanagedItems = unmanagedAll.filter(unmanagedMatches);
    if (unmanagedItems.length) {
      shown += unmanagedItems.length;
      const collapsed = !filtering && collapsedGroups.has('unmanaged');
      const style = KIND_STYLES.unmanaged;
      const header = el('button', 'group');
      header.type = 'button';
      header.setAttribute('aria-expanded', String(!collapsed));
      header.style.setProperty('--kind', style.color);
      header.append(icon(style.icon, style.color));
      header.append(el('span', 'group-label', 'NOT IN AKIT'));
      header.append(el('span', 'group-count', String(unmanagedItems.length)));
      header.append(el('span', 'group-caret', collapsed ? '▸' : '▾'));
      if (filtering) header.title = 'Clear the filter to collapse groups';
      header.addEventListener('click', () => {
        if (filtering) return;
        if (collapsedGroups.has('unmanaged')) collapsedGroups.delete('unmanaged');
        else collapsedGroups.add('unmanaged');
        scheduleSave();
        render();
      });
      rows.push(header);
      if (!collapsed) {
        for (const item of unmanagedItems) rows.push(unmanagedView(item));
      }
    }
    const scopeFiltering = !scopeFilter.project || !scopeFilter.global;
    if ((a.items.length || unmanagedAll.length) && shown === 0 && (filtering || scopeFiltering)) {
      rows.push(empty('No kits match the filter.'));
    }
  }

  const keys = visibleGroupKeys();
  const allCollapsed = keys.length > 0 && keys.every((key) => collapsedGroups.has(key));
  ui.collapseAll.textContent = allCollapsed ? '▼' : '▲';
  ui.collapseAll.title = allCollapsed ? 'Expand all groups' : 'Collapse all groups';
  ui.collapseAll.disabled = filtering || !keys.length;

  const issues = counts ? counts.problems + counts.notRendered : 0;
  ui.problems.textContent = issues > 0 ? `Problems ${issues}` : 'Problems';

  const manifests = a?.manifests;
  const anyUpdating = updating.project || updating.global;
  for (const [scope, button] of Object.entries(ui.update)) {
    const busy = updating[scope];
    const hasManifest = scope === 'project' ? Boolean(manifests?.project) : Boolean(manifests?.user);
    button.disabled = !cwd || anyUpdating || !hasManifest;
    button.classList.toggle('busy', busy);
    button.title = !cwd
      ? 'Open a project first'
      : !hasManifest
        ? `No ${scope} manifest`
        : busy
          ? `Running akit update --${scope}…`
          : `Run akit update --${scope}`;
    const label = button.querySelector('.label');
    if (label) label.textContent = busy ? 'Updating…' : scope === 'project' ? 'Update project' : 'Update global';
  }

  ui.scroll.replaceChildren(...rows);

  const harnesses = a?.harnesses ?? [];
  const list = [];
  if (harnesses.length) {
  const hStyle = KIND_STYLES.harnesses;
  const header = el('div', 'group static');
  header.style.setProperty('--kind', hStyle.color);
  header.append(icon(hStyle.icon, hStyle.color));
  header.append(el('span', 'group-label', 'HARNESSES'));
  header.append(el('span', 'group-count', String(harnesses.length)));
  list.push(header);
  for (const harness of harnesses) {
    const kinds = harness.kinds.join(', ');
    const sending = Object.entries(harness.sending).map(([kind, door]) => `${kind} via ${door}`);
    const notes = [
      harness.scopes.length ? 'in manifest' : null,
      !harness.hasMachine ? 'cloud' : null,
      kinds,
      ...sending,
    ]
      .filter(Boolean)
      .join(' · ');
    const row = el('div', 'harness');
    row.append(icon(hStyle.icon, hStyle.color));
    row.append(el('span', 'harness-name', harness.name));
    const note = el('span', `harness-notes${harness.known ? '' : ' err'}`, notes);
    note.title = notes;
    row.append(note);
    const state = harness.detected
      ? { glyph: '✓', cls: 'ok', tip: 'Detected on this machine' }
      : !harness.known
        ? { glyph: '!', cls: 'err', tip: 'Unknown harness' }
        : { glyph: '○', cls: 'dim', tip: 'Not detected here, selected by manifest' };
    const mark = el('span', `state ${state.cls}`, state.glyph);
    mark.title = state.tip;
    row.append(mark);
    list.push(row);
  }
  }
  if (summary.text || findings.length || (a?.collisions ?? []).length) {
    const collapsed = !filtering && collapsedGroups.has('doctor');
    const style = KIND_STYLES.doctor;
    const header = el('button', 'group');
    header.type = 'button';
    header.setAttribute('aria-expanded', String(!collapsed));
    header.style.setProperty('--kind', style.color);
    header.append(icon(style.icon, style.color));
    header.append(el('span', 'group-label', 'AKIT DOCTOR'));
    header.append(el('span', 'group-count', String(findings.length || summary.total)));
    header.append(el('span', 'group-caret', collapsed ? '▸' : '▾'));
    if (filtering) header.title = 'Clear the filter to collapse groups';
    header.addEventListener('click', () => {
      if (filtering) return;
      if (collapsedGroups.has('doctor')) collapsedGroups.delete('doctor');
      else collapsedGroups.add('doctor');
      scheduleSave();
      render();
    });
    list.push(header);
    if (!collapsed) {
      if (summary.text) list.push(el('div', `banner ${summary.severe ? 'err' : 'warn'}`, summary.text));
      for (const collision of a?.collisions ?? []) {
        if (query && !`${collision.kind} ${collision.name} ${collision.wantedBy.map((w) => w.sourceLabel).join(' ')}`.toLowerCase().includes(query)) {
          continue;
        }
        const row = el('div', 'collision');
        row.append(el('span', 'bang', '!'));
        row.append(
          el(
            'span',
            '',
            `${collision.kind} "${collision.name}" is wanted by ${collision.wantedBy.map((w) => `${w.sourceLabel} (${w.scope})`).join(', ')}`,
          ),
        );
        list.push(row);
      }
      for (const finding of findings) {
        const row = el('div', 'finding');
        row.append(el('span', 'bang', '!'));
        const body = el('div', 'finding-body');
        body.append(el('div', 'finding-what', finding.what || finding.check));
        if (finding.fix) {
          const fix = el('div', 'finding-fix');
          fix.append(el('span', '', finding.fix));
          fix.append(copyAction(finding.fix, 'Fix copied', 'copy', 'Copy fix command'));
          body.append(fix);
        }
        row.append(body);
        list.push(row);
      }
    }
  }
  ui.footer.hidden = !list.length;
  ui.footer.replaceChildren(...list);
}

host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  setCwd(ctx.directory ?? null);
});

host.onDirectory((directory) => setCwd(directory ?? null));

host.onServiceEvent((event) => {
  if (event.topic === 'akit-changed') {
    const target = event.data?.cwd;
    if (target !== null && target !== undefined && target !== cwd) return;
    load(true);
    return;
  }
  if (event.topic === 'akit-update-done' || event.topic === 'akit-update-error') {
    const scope = event.data?.scope === 'global' ? 'global' : 'project';
    clearUpdateTimer(scope);
    updating[scope] = false;
    if (event.topic === 'akit-update-done') {
      const moved = Number(event.data?.moved) || 0;
      const label = scope === 'global' ? 'Global kits' : 'Project kits';
      const message = event.data?.changed
        ? `${label} updated${moved ? ` (${moved} moved)` : ''}`
        : `${label} already up to date`;
      host.toast({ kind: 'success', message }).catch(() => {});
    } else {
      const first = String(event.data?.error ?? 'Update failed').split('\n')[0];
      host.toast({ kind: 'error', message: `Update failed: ${first}` }).catch(() => {});
      if (event.data?.cwd === cwd || scope === 'global') load(true);
    }
    render();
  }
});


render();
