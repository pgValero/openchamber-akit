# akit for OpenChamber

OpenChamber extension equivalent to [herdr-akit](https://github.com/pgValero/herdr-akit): adds an `akit` panel to the right-hand rail showing what `akit` has configured for the active project: skills, rules and agents, their scope (project/global), source, pin, harnesses they render to, and problems or collisions.

It reads `akit list --json` in the active project's folder and never changes anything on its own. The only writes are the explicit **Update project** / **Update global** buttons, which run `akit update --project --json` / `akit update --global --json` (fetch sources, move pins and render).

## Contents

- `panel/` — extension panel (`index.html` + built `main.js`).
- `service/main.js` — local service that runs `akit`, reads frontmatter and scans unmanaged folders.
- `src/model.js` — pure transform for `akit list --json` and frontmatter parser.
- `assets/`, `icon.svg` — icons.

## Requirements

- OpenChamber `>= 2.10.2` (web or desktop).
- `akit` on `PATH` (`uv tool install federated-agent-kits`). If missing, it tries `uvx --from federated-agent-kits akit list --json`.
- Node and npm only to build and run tests.

## Build

```sh
npm install
npm run build
```

## Install

1. Open **Settings → Extensions**.
2. Paste this folder's absolute path into **Folder, ZIP, or URL** and click **Add**.
3. Approve the local service (runs `akit`, `uvx` and `git`).
4. Click the `akit` icon in the right-hand rail.

## Usage

- Content follows OpenChamber's active project.
- **Update project** / **Update global** run `akit update` for that scope in the background (needs network; disabled without a manifest for that scope). They show a spinner and a toast with the result, then reload the inventory; any manifest or rendered-file changes are left for you to review/commit.
- `↻` refreshes manually. The panel only reloads when opened, when the project changes, when `↻` is clicked, and after the Update buttons finish; there is no periodic polling or file watch.
- The `N project` / `N global` chips toggle scope filtering (both on shows everything). Filter kits by name, source, description or target, or toggle **Problems** (with its count) to show only problems and unrendered targets. Click a group header (`SKILLS`, `RULES`, `AGENTS`) to collapse it, or the `▲`/`▼` button to collapse/expand all groups. `/` focuses the search and `Esc` clears it.
- Click an entry to expand it: frontmatter description, source id, source (https sources open in the browser), commit (and PR), part of the source, and each target (harness, path and whether it is rendered). Use the `copy` buttons or click a target path to copy it.
- The `↗` button beside each target path (and each unmanaged skill/agent path) opens that file in a read-only viewer inside the panel (with copy and `Esc` to close). For a skill target directory it opens its `SKILL.md`; unrendered targets keep the button disabled.
- The `NOT IN AKIT` section lists skills and agents found in OpenCode-compatible folders (project and global `.opencode/`, `.claude/`, `.agents/`, `.codex/`, `.cursor/`, project `.github/`, global `.copilot/` skills, and `.opencode/agents/`) that no akit subscription renders there. They are expandable like akit entries.
- `AKIT DOCTOR` shows `akit doctor --json` findings with their fix command (copyable) when there are any.
- Top notices summarize problems, unrendered targets and collisions; the `HARNESSES` section lists harnesses detected or selected by manifests. If a refresh fails, the last inventory stays visible with the error above it.
- Collapsed groups and expanded entries are remembered across restarts through extension storage.
- On mobile, the panel is available as a workspace tab (it needs `panel.mobile: true`).

## Limitations

- The service runs next to the OpenChamber server; `akit` must be installed (or `uvx` available) on that machine.
- Changes made outside the panel (for example running `akit add` in a terminal) show up after clicking `↻` or reopening the panel.
- The panel follows OpenChamber's active project, not a focused terminal.
- `NOT IN AKIT` only scans the folders listed above; skills or agents provided dynamically by plugins or other harnesses are not shown.
- `AKIT DOCTOR` needs an `akit` version that supports `doctor --json`; with an older version the section simply stays hidden.

## Tests

```sh
npm test
```
