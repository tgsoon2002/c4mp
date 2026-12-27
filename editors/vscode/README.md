# C4MP for VS Code

C4MP is a free, open-source C4 architecture map of your code. This extension shows the map, your plan and your task board inside VS Code, and marks where the code drifts from the plan. It runs the `c4mp` program you already have installed.

[Website](https://tgsoon2002.github.io/c4mp/) · [Live demo](https://tgsoon2002.github.io/c4mp/demo/) · [Source on GitHub](https://github.com/tgsoon2002/c4mp)

Version 0.14.0. License: Apache-2.0.

## Install

1. Install the `c4mp` program ([all ways to install it](https://github.com/tgsoon2002/c4mp-releases#install)). macOS or Linux:

   ```
   curl -fsSL https://github.com/tgsoon2002/c4mp-releases/releases/latest/download/install.sh | sh
   ```

2. Install this extension: search for **C4MP** in the Extensions view.

Then reload the window. The C4MP icon appears in the activity bar. To remove it: `code --uninstall-extension tgsoon2002.c4mp`.

## Requirements

- `c4mp` 0.12.0 or newer, installed on your machine. The extension does not bundle a binary. If `c4mp` is older, the extension says it needs 0.12.0 or newer.
- If `c4mp` is not on your PATH, set `c4mp.path` (the program, or a `.js` file run with node).
- A folder with a `.c4mp` plan. If the workspace has none, use **Pick .c4mp folder...** or **Create plan here (c4mp init)** in the side bar.

## Where things are

- Side bar (the C4MP icon): You, Settings and tools, My board, and three collapsed views: Plan checks, This file, Architecture.
- Map tab: **C4MP: Open Map** shows the plan map in an editor tab.
- Command palette: the commands below.

## Commands

| Command id | Title |
|---|---|
| `c4mp.init` | C4MP: Init Plan Here |
| `c4mp.serve.start` | C4MP: Start Live Serve |
| `c4mp.serve.stop` | C4MP: Stop Live Serve |
| `c4mp.serve.copyLink` | C4MP: Copy Serve Link |
| `c4mp.openMap` | C4MP: Open Map |
| `c4mp.export` | C4MP: Export Map... |
| `c4mp.check` | C4MP: Check Project |
| `c4mp.setProjectFolder` | C4MP: Set Project Folder... |
| `c4mp.report` | C4MP: Report a Problem... |
| `c4mp.version` | C4MP: Show Version |

The side bar and the map use more commands (Start Engine, Reveal, Open File, Plan for File, New Item, Move Item, Change Who I Am, Change Port, Reload Map, Restart Server, Show Checks); they are not in the palette.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `c4mp.path` | empty | The c4mp program, or a `.js` file run with node. Empty: look on PATH. |
| `c4mp.projectFolder` | empty | The folder that holds `.c4mp`, or the `.c4mp` folder itself. |
| `c4mp.extraArgs` | `[]` | Extra arguments passed to every c4mp call (for example `--lang`, `--ignore`). |
| `c4mp.autoStart` | `true` | Start the C4MP engine when a project with a plan is opened. Off: no c4mp program runs until you press **Start** (side bar or status bar) or use a C4MP command; that start counts for this window only. The same switch is **Start by itself** in Settings and tools. |
| `c4mp.serve.port` | `0` | Port for the live serve. 0 = the port c4mp keeps for this repo. |
| `c4mp.serve.stopOnClose` | `true` | Stop a serve this window started when the window closes. |
| `c4mp.serve.autoStart` | `false` | Open Map with no serve running starts the live serve by itself. Off: it shows the last snapshot with a Start live serve button. |
| `c4mp.problems.level` | `warning` | Lowest severity shown as a problem (info, warning, critical). |
| `c4mp.lsp.enabled` | `true` | Run the c4mp language server for problems and hovers. |
| `c4mp.codeLens.enabled` | `true` | Show the plan line above functions. |
| `c4mp.map.openBeside` | `true` | Open files beside the map. |

## The map

The map shows a static snapshot until a live serve runs (banner: "Serve is stopped. Showing the last snapshot."). Start live serve, and the page refreshes when the plan changes. Alt+click a box (or click its open icon) to open the file in the other column. "You are here" follows the active editor tab. The map theme is Auto by default and follows VS Code; the theme is never saved to `~/.c4mp/settings.json`.

## Known limits

- A serve started in a terminal without `--embed vscode` is not adopted: the map stays static. Start it with `c4mp serve --embed vscode`, or from the extension.
- Remote workspaces (SSH, containers, WSL) are not checked yet.
- The extension stops only a serve it started itself. Stop any other one in its terminal (Ctrl+C) or with `c4mp serve --stop`.
- Not on Open VSX yet.

## Troubleshooting

- "c4mp not found": set `c4mp.path`, or put `c4mp` on your PATH, then run **C4MP: Show Version**.
- Wrong project: **C4MP: Set Project Folder...** (Pick .c4mp folder).
- Problems or map empty: **C4MP: Check Project**, and read the C4MP output channel.
- Something else: **C4MP: Report a Problem...** opens the issues page with your versions and OS filled in.

## Test in a real VS Code

`e2e/run.js` installs the `.vsix` in a throwaway profile, drives a real VS Code window and writes one result and one screenshot per step. It does nothing unless `C4MP_VSCODE_E2E=1` is set (macOS only); how to run it is at the top of the file.
