// Pure transforms for `akit list --json`; no Herdr or GPUI imports (tested with node --test).

const KIND_ORDER = ["skills", "rules", "agents"];
export const KIND_LABELS = { skills: "Skills", rules: "Rules", agents: "Agents" };

export function shortSource(source) {
  if (!source) return "";
  return String(source)
    .split("#")[0]
    .replace(/^https?:\/\//, "")
    .replace(/^ssh:\/\//, "")
    .replace(/^git@([^:]+):/, "$1/")
    .replace(/\.git$/, "")
    .replace(/\/$/, "")
    .replace(/^(github|gitlab|codeberg)\.com\//, "");
}

export function shortCommit(value) {
  return value ? String(value).slice(0, 7) : "";
}

export function scopeLabel(scope) {
  return scope === "user" || scope === "global" ? "global" : "project";
}

export function frontmatterDescription(text) {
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
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
      value = value.slice(1, -1);
    return value.trim() || null;
  }
  return null;
}

export function joinPath(base, rel) {
  const slash = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  return base.replace(/[\\/]+$/, "") + slash + rel.replace(/^[\\/]+/, "").split("/").join(slash);
}

export function partFilePath(kind, resolvedTo, relative) {
  if (!resolvedTo || relative === null || relative === undefined) return null;
  if (kind === "skills") {
    return relative === "." || relative === "" ? joinPath(resolvedTo, "SKILL.md") : joinPath(resolvedTo, joinPath(relative, "SKILL.md"));
  }
  if (kind === "rules" || kind === "agents") {
    return relative === "." || relative === "" ? null : joinPath(resolvedTo, relative);
  }
  return null;
}

export function normalizeList(payload) {
  const manifestsRaw = payload?.manifests ?? {};
  const manifests = { project: manifestsRaw.project ?? null, user: manifestsRaw.user ?? null };
  const subscriptions = Array.isArray(payload?.subscriptions) ? payload.subscriptions : [];
  const items = [];
  const seen = new Map();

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
      mergesInto: sub.merges_into ?? null,
    };
    const parts = Array.isArray(sub.parts) ? sub.parts : [];
    const list = parts.length
      ? parts
      : [{ name: sub.rendered_name || sub.name || "(unnamed)", found_as: sub.name || "", relative: null, targets: [] }];
    for (const part of list) {
      const targets = (Array.isArray(part.targets) ? part.targets : []).map((target) => ({
        harness: target.harness ?? "",
        path: target.path ?? "",
        region: target.region ?? null,
        rendered: Boolean(target.rendered),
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
        status: base.problem ? "problem" : targets.length === 0 ? "none" : missing.length ? "missing" : "ok",
      });
    }
  }

  const kinds = KIND_ORDER.map((kind) => ({ kind, label: KIND_LABELS[kind], items: items.filter((item) => item.kind === kind) }))
    .filter((group) => group.items.length);
  const collisions = (Array.isArray(payload?.collisions) ? payload.collisions : []).map((collision) => ({
    kind: collision.kind ?? "",
    name: collision.name ?? "",
    wantedBy: (Array.isArray(collision.wanted_by) ? collision.wanted_by : []).map((entry) => ({
      source: entry.source ?? "",
      sourceLabel: shortSource(entry.source ?? ""),
      scope: scopeLabel(entry.scope),
      line: entry.line ?? null,
    })),
  }));
  const harnesses = (Array.isArray(payload?.harnesses) ? payload.harnesses : [])
    .map((harness) => ({
      name: harness.name ?? "",
      known: harness.known !== false,
      detected: Boolean(harness.detected),
      hasMachine: Boolean(harness.has_a_machine),
      kinds: Array.isArray(harness.kinds) ? harness.kinds : [],
      scopes: Array.isArray(harness.scopes) ? harness.scopes.map(scopeLabel) : [],
      sending: harness.sending && typeof harness.sending === "object" ? harness.sending : {},
    }))
    .filter((harness) => harness.detected || harness.scopes.length > 0 || Object.keys(harness.sending).length > 0 || !harness.known);

  const counts = {
    items: items.length,
    project: items.filter((item) => item.scope === "project").length,
    global: items.filter((item) => item.scope === "global").length,
    problems: items.filter((item) => Boolean(item.problem)).length,
    notRendered: items.filter((item) => !item.problem && item.targets.length > 0 && item.missing.length > 0).length,
    collisions: collisions.length,
  };
  return { manifests, items, kinds, collisions, harnesses, counts };
}
