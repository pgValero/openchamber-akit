import test from "node:test";
import assert from "node:assert/strict";
import { frontmatterDescription, normalizeList, partFilePath, shortCommit, shortSource } from "../src/model.js";

test("frontmatterDescription reads quoted, folded and plain values", () => {
  assert.equal(frontmatterDescription('---\nname: x\ndescription: "Audit SEO."\n---\n# X\n'), "Audit SEO.");
  assert.equal(frontmatterDescription("---\ndescription: >-\n  Folded line one\n  and line two.\nname: x\n---\n"), "Folded line one and line two.");
  assert.equal(frontmatterDescription("---\ndescription: 'Single quoted'\n---\n"), "Single quoted");
  assert.equal(frontmatterDescription("# No frontmatter\n"), null);
  assert.equal(frontmatterDescription("---\nname: x\n---\n"), null);
});

test("shortSource and shortCommit trim transport noise", () => {
  assert.equal(shortSource("https://github.com/coreyhaines31/marketingskills"), "coreyhaines31/marketingskills");
  assert.equal(shortSource("git@github.com:org/repo.git"), "org/repo");
  assert.equal(shortSource("/home/me/kits"), "/home/me/kits");
  assert.equal(shortCommit("1f837447b20bb6f0e72d87b80ece1c221c362c7d"), "1f83744");
});

test("partFilePath joins skill dirs and rule files", () => {
  assert.equal(partFilePath("skills", "/cache/mk", "skills/seo-audit"), "/cache/mk/skills/seo-audit/SKILL.md");
  assert.equal(partFilePath("skills", "/cache/mk", "."), "/cache/mk/SKILL.md");
  assert.equal(partFilePath("rules", "C:\\cache\\kits", "rules/style.md"), "C:\\cache\\kits\\rules\\style.md");
  assert.equal(partFilePath("agents", "/cache/kits", null), null);
});

test("normalizeList flattens parts and reports problems, missing renders and collisions", () => {
  const payload = {
    manifests: { user: null, project: "/repo/.akit.yaml" },
    subscriptions: [
      {
        kind: "skills",
        name: "seo-audit",
        rendered_name: "seo-audit",
        source: "https://github.com/coreyhaines31/marketingskills",
        pin: "1f837447b20bb6f0e72d87b80ece1c221c362c7d",
        scope: "project",
        resolved_to: "/cache/marketingskills",
        commit: "1f837447b20bb6f0e72d87b80ece1c221c362c7d",
        problem: null,
        parts: [
          {
            name: "seo-audit",
            found_as: "seo-audit",
            relative: "skills/seo-audit",
            targets: [{ harness: "opencode", path: "/repo/.agents/skills/seo-audit", region: null, rendered: true }],
          },
        ],
      },
      {
        kind: "skills",
        name: "docs",
        rendered_name: "docs",
        source: "/home/me/kits",
        pin: "abc1234",
        scope: "user",
        resolved_to: "/cache/kits",
        commit: "abc1234",
        problem: null,
        parts: [
          {
            name: "docs",
            found_as: "docs",
            relative: "docs",
            targets: [{ harness: "opencode", path: "/home/me/.agents/skills/docs", region: null, rendered: true }],
          },
          {
            name: "notes",
            found_as: "docs",
            relative: "notes",
            targets: [{ harness: "opencode", path: "/home/me/.agents/skills/notes", region: null, rendered: false }],
          },
        ],
      },
      {
        kind: "rules",
        name: "style",
        rendered_name: "style",
        source: "https://github.com/acme/kits",
        pin: null,
        scope: "project",
        resolved_to: null,
        commit: null,
        problem: "this source does not hold a rule called style",
        parts: [],
      },
    ],
    harnesses: [
      { name: "opencode", known: true, detected: true, has_a_machine: true, kinds: ["skills", "rules"], scopes: [], sending: {} },
      { name: "copilot-ci", known: true, detected: false, has_a_machine: false, kinds: ["skills", "rules"], scopes: ["project"], sending: { rules: "instructions" } },
      { name: "cursor-local", known: true, detected: false, has_a_machine: true, kinds: ["skills", "rules"], scopes: [], sending: {} },
    ],
    collisions: [
      { kind: "skills", name: "docs", wanted_by: [{ source: "/other/kits", scope: "project", line: 4 }] },
    ],
  };

  const result = normalizeList(payload);
  assert.equal(result.manifests.project, "/repo/.akit.yaml");
  assert.equal(result.items.length, 4);
  assert.deepEqual(result.kinds.map((group) => group.kind), ["skills", "rules"]);
  assert.deepEqual(result.kinds[0].items.map((item) => item.name), ["seo-audit", "docs", "notes"]);
  assert.equal(result.items[0].status, "ok");
  assert.equal(result.items[1].scope, "global");
  assert.equal(result.items[2].status, "missing");
  assert.equal(result.items[1].key === result.items[2].key, false);
  assert.equal(result.items[3].status, "problem");
  assert.equal(result.items[3].filePath, null);
  assert.equal(result.items[2].filePath, "/cache/kits/notes/SKILL.md");
  assert.equal(result.items[0].filePath, "/cache/marketingskills/skills/seo-audit/SKILL.md");
  assert.deepEqual(result.harnesses.map((harness) => harness.name), ["opencode", "copilot-ci"]);
  assert.equal(result.collisions[0].wantedBy[0].scope, "project");
  assert.deepEqual(result.counts, { items: 4, project: 2, global: 2, problems: 1, notRendered: 1, collisions: 1 });
});

test("normalizeList survives an empty or partial payload", () => {
  assert.deepEqual(normalizeList({}).counts, { items: 0, project: 0, global: 0, problems: 0, notRendered: 0, collisions: 0 });
  assert.equal(normalizeList({ manifests: { user: "/home/me/.config/akit/manifest.yaml", project: null } }).manifests.user, "/home/me/.config/akit/manifest.yaml");
});
