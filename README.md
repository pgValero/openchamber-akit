# akit for OpenChamber

OpenChamber extension equivalent to [herdr-akit](https://github.com/pgValero/herdr-akit): adds an `akit` panel to the right-hand rail showing what `akit` has configured for the active project: skills, rules and agents, their scope (project/global), source, pin, harnesses they render to, and problems or collisions.

It reads `akit list --json` in the active project's folder and never changes anything on its own. The only writes are the explicit **Update project** / **Update global** buttons, which run `akit update --project --json` / `akit update --global --json` (fetch sources, move pins and render).

## Contents

- `panel/` — extension panel (`index.html` + built `main.js`).
- `service/main.js` — local service that runs `akit`, reads frontmatter and watches manifests.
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
4. Click the `akit` icon in the right-hand rail. It is also available full-screen from **Pages** in the sidebar.

## Usage

- Content follows OpenChamber's active project.
- **Update project** / **Update global** run `akit update` for that scope in the background (needs network; disabled without a manifest for that scope). They show a spinner and a toast with the result, then reload the inventory; any manifest or rendered-file changes are left for you to review/commit.
- `↻` refreshes manually and shows the last update time. It also refreshes when the project changes, when the project `.akit.yaml` or global `manifest.yaml` changes (local watch, instantly), and on a 15 s poll while the window is visible.
- The `N project` / `N global` chips toggle scope filtering (both on shows everything). Filter kits by name, source, description or target, or toggle **Problems** (with its count) to show only problems and unrendered targets. Click a group header (`SKILLS`, `RULES`, `AGENTS`) to collapse it, or the `▲`/`▼` button to collapse/expand all groups. `/` focuses the search and `Esc` clears it.
- Click an entry to expand it: frontmatter description, source id, source (https sources open in the browser), commit (and PR), part of the source, and each target (harness, path and whether it is rendered). Use the `copy` buttons or click a target path to copy it.
- The `NOT IN AKIT` section lists skills and agents found in OpenCode-compatible folders (project and global `.opencode/`, `.claude/`, `.agents/`, `.codex/`, `.cursor/`, project `.github/`, global `.copilot/` skills, and `.opencode/agents/`) that no akit subscription renders there. They are expandable like akit entries.
- `AKIT DOCTOR` shows `akit doctor --json` findings with their fix command (copyable) when there are any.
- Top notices summarize problems, unrendered targets and collisions; the `HARNESSES` section lists harnesses detected or selected by manifests. If a refresh fails, the last inventory stays visible with the error above it.
- Collapsed groups and expanded entries are remembered across restarts through extension storage.
- On mobile, the panel is available as a workspace tab and the full-screen page under More.

## Limitations

- The service runs next to the OpenChamber server. Remote spaces have no local watch: the poll and refresh button remain, and `akit` must be installed (or `uvx` available) on that machine.
- Watch sets are kept per project while its panel is used and dropped after 10 minutes without requests.
- Changes to rendered files (`.agents/skills/`, `.akit/`) do not trigger the instant watch; the poll or manual refresh picks them up.
- The panel follows OpenChamber's active project, not a focused terminal.
- `NOT IN AKIT` only scans the folders listed above; skills or agents provided dynamically by plugins or other harnesses are not shown.
- `AKIT DOCTOR` needs an `akit` version that supports `doctor --json`; with an older version the section simply stays hidden.

## Tests

```sh
npm test
```
