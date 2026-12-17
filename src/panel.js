import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import skillIcon from '../assets/skill.svg';
import ruleIcon from '../assets/rule.svg';
import agentIcon from '../assets/agent.svg';
import harnessIcon from '../assets/harness.svg';

const host = connectHost();
const root = document.querySelector('#root');
const POLL_MS = 15000;
const KIND_STYLES = {
  skills: { icon: skillIcon, color: 'var(--oc-info)' },
  rules: { icon: ruleIcon, color: 'var(--oc-warning)' },
  agents: { icon: agentIcon, color: 'var(--oc-primary)' },
  harnesses: { icon: harnessIcon, color: 'var(--oc-success)' },
};

let cwd = null;
let home = '';
let data = null;
let error = null;
let loading = false;
let queued = false;
let token = 0;
let pollAt = 0;
const expanded = new Set();

root.innerHTML = `
  <div class="akit-panel">
    <div class="head">
      <span class="title">akit</span>
      <span class="count" hidden></span>
      <span class="spacer"></span>
      <button class="icon-btn" type="button" data-refresh title="Refresh" aria-label="Refresh">↻</button>
    </div>
    <div class="loc">
      <span class="cwd"></span>
      <span class="summary"></span>
    </div>
    <div class="scroll"></div>
    <div class="footer" hidden></div>
  </div>`;

const ui = {
  count: root.querySelector('.count'),
  refresh: root.querySelector('[data-refresh]'),
  cwd: root.querySelector('.cwd'),
  summary: root.querySelector('.summary'),
  scroll: root.querySelector('.scroll'),
  footer: root.querySelector('.footer'),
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

function kv(label, value, { wrap = false, color = '' } = {}) {
  const row = el('div', 'kv');
  row.append(el('span', 'kv-label', label));
  const val = el('span', `kv-value${wrap ? ' wrap' : ''}`, value);
  if (!wrap) val.title = value;
  if (color) val.style.color = color;
  row.append(val);
  return row;
}

function shortCwd(path) {
  if (!path) return '';
  if (!home) return path;
  if (path === home) return '~';
  if (path.startsWith(home + '/') || path.startsWith(home + '\\')) return '~' + path.slice(home.length);
  return path;
}

function updateBadge() {
  const c = data?.analysis?.counts;
  const severe = c ? c.problems + c.collisions : 0;
  host.setBadge(severe > 0 ? severe : null).catch(() => {});
}

function load() {
  if (!cwd) return;
  if (loading) {
    queued = true;
    return;
  }
  loading = true;
  const myCwd = cwd;
  const myToken = ++token;
  pollAt = Date.now() + POLL_MS;
  render();
  host
    .serviceRequest({ method: 'GET', path: '/inventory', query: { cwd: myCwd } })
    .then((result) => {
      if (myToken !== token || myCwd !== cwd) return;
      let body;
      try {
        body = JSON.parse(result.body);
      } catch {
        throw new Error(`Unexpected service answer (HTTP ${result.status}).`);
      }
      if (result.status !== 200 || body.error) throw new Error(body.error || `HTTP ${result.status}`);
      data = { analysis: body.analysis, descriptions: body.descriptions ?? {} };
      home = body.home ?? home;
      error = null;
    })
    .catch((e) => {
      if (myToken !== token || myCwd !== cwd) return;
      error = String(e?.message ?? e);
      data = null;
    })
    .finally(() => {
      if (myToken !== token || myCwd !== cwd) return;
      loading = false;
      updateBadge();
      render();
      if (queued) {
        queued = false;
        load();
      }
    });
}

function setCwd(next) {
  next = next || null;
  if (next === cwd) return;
  cwd = next;
  token++;
  expanded.clear();
  data = null;
  error = null;
  loading = false;
  queued = false;
  pollAt = 0;
  updateBadge();
  render();
  if (cwd) load();
}

ui.refresh.addEventListener('click', () => load());

function itemView(item, a) {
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
    render();
  });
  wrap.append(head);

  if (open && desc) wrap.append(el('div', 'desc', desc));

  if (open) {
    const detail = el('div', 'detail');
    if (item.foundAs && item.foundAs !== item.name) detail.append(kv('source id', item.foundAs));
    detail.append(kv('source', item.source || '(unknown)'));
    if (item.commit) {
      const extra = [item.pullRequest ? `PR #${item.pullRequest}` : null, item.mergesInto ? `→ ${item.mergesInto}` : null]
        .filter(Boolean)
        .join(' ');
      detail.append(kv('commit', `${String(item.commit).slice(0, 7)}${extra ? ` · ${extra}` : ''}`));
    }
    if (item.relative) detail.append(kv('part', item.relative));
    for (const target of item.targets) {
      const row = el('div', 'kv');
      row.append(el('span', 'kv-label', 'target'));
      const val = el('span', 'kv-value target');
      const text = target.region ? `${target.path} · ${target.region}` : target.path;
      row.title = text;
      val.append(el('span', 'target-harness', target.harness || '?'));
      const path = el('span', 'target-path', target.path);
      path.title = text;
      val.append(path);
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

function render() {
  const a = data?.analysis;
  const counts = a?.counts;

  ui.count.hidden = !counts?.items;
  ui.count.textContent = counts?.items ? String(counts.items) : '';
  ui.cwd.textContent = cwd ? shortCwd(cwd) : 'No folder';
  ui.cwd.title = cwd ?? '';
  ui.summary.textContent = counts && counts.items > 0 ? `${counts.project} project · ${counts.global} global` : '';

  const rows = [];

  if (a && (counts.problems > 0 || counts.collisions > 0 || counts.notRendered > 0)) {
    const severe = counts.problems > 0 || counts.collisions > 0;
    const parts = [];
    if (counts.problems) parts.push(`${counts.problems} problem${counts.problems === 1 ? '' : 's'}`);
    if (counts.notRendered) parts.push(`${counts.notRendered} not rendered`);
    if (counts.collisions) parts.push(`${counts.collisions} collision${counts.collisions === 1 ? '' : 's'}`);
    rows.push(el('div', `banner ${severe ? 'err' : 'warn'}`, parts.join(' · ')));
  }

  if (!cwd) {
    rows.push(empty('No folder for this space.'));
  } else if (loading && !a && !error) {
    rows.push(empty('Loading akit inventory…'));
  } else if (error) {
    const box = el('div', 'empty');
    box.append(el('div', 'err strong', 'akit list failed'));
    box.append(el('div', 'hint', error.slice(0, 2000)));
    rows.push(box);
  } else if (a) {
    for (const collision of a.collisions) {
      const row = el('div', 'collision');
      row.append(el('span', 'bang', '!'));
      row.append(
        el(
          'span',
          '',
          `${collision.kind} "${collision.name}" is wanted by ${collision.wantedBy.map((w) => `${w.sourceLabel} (${w.scope})`).join(', ')}`,
        ),
      );
      rows.push(row);
    }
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
    for (const group of a.kinds) {
      const style = KIND_STYLES[group.kind];
      const header = el('div', 'group');
      header.style.setProperty('--kind', style.color);
      header.append(icon(style.icon, style.color));
      header.append(el('span', 'group-label', group.label.toUpperCase()));
      header.append(el('span', 'group-count', String(group.items.length)));
      rows.push(header);
      for (const item of group.items) rows.push(itemView(item, a));
    }
  }

  ui.scroll.replaceChildren(...rows);

  const harnesses = a?.harnesses ?? [];
  ui.footer.hidden = !harnesses.length;
  if (!harnesses.length) {
    ui.footer.replaceChildren();
    return;
  }
  const hStyle = KIND_STYLES.harnesses;
  const header = el('div', 'group');
  header.style.setProperty('--kind', hStyle.color);
  header.append(icon(hStyle.icon, hStyle.color));
  header.append(el('span', 'group-label', 'HARNESSES'));
  header.append(el('span', 'group-count', String(harnesses.length)));
  const list = [header];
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
  ui.footer.replaceChildren(...list);
}

host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  setCwd(ctx.directory ?? null);
});

host.onDirectory((directory) => setCwd(directory ?? null));

host.onServiceEvent((event) => {
  if (event.topic !== 'akit-changed') return;
  if (event.data?.cwd !== cwd) return;
  pollAt = 0;
  load();
});

setInterval(() => {
  if (document.visibilityState === 'hidden' || loading || !cwd) return;
  if (Date.now() >= pollAt) load();
}, 1000);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || loading || !cwd) return;
  if (Date.now() >= pollAt) load();
});

render();
