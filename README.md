<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/png/c4mp-logo-dark@2x.png">
    <img src="brand/png/c4mp-logo-light@2x.png" alt="C4MP" width="360">
  </picture>
</p>

<p align="center"><strong>C4MP: your crew, your map, your plan, in one camp.</strong></p>

C4MP is an open-source architecture map you and your AI agents share: plan, code and board in one place, checked against each other. The 4 is the C4 model's four zoom levels (system, containers, components, code); C, M, P are Crew, Map, Plan.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.gif">
    <img src="docs/media/hero.gif" alt="The zoomable C4MP map" width="800">
  </picture>
</p>

Watch the trailer: [docs/media/trailer.mp4](docs/media/trailer.mp4) (it moves to YouTube later).

Try it in your browser: **[live demo](https://tgsoon2002.github.io/c4mp/)** (a made-up Shop project, no install).

Has your GitHub repository a `.c4mp` folder? Open it with **[C4MP Lite](https://tgsoon2002.github.io/c4mp/lite/)**: plan, board and simulations in the browser, read-only, nothing to install.

## Install

```sh
# Homebrew
brew install tgsoon2002/c4mp/c4mp

# or the install script (macOS, Linux)
curl -fsSL https://github.com/tgsoon2002/c4mp-releases/releases/latest/download/install.sh | sh

# Windows (PowerShell)
irm https://github.com/tgsoon2002/c4mp-releases/releases/latest/download/install.ps1 | iex

# Windows (Scoop)
scoop bucket add c4mp https://github.com/tgsoon2002/scoop-c4mp
scoop install c4mp

# or from source (Node 20+)
npm ci && npm run build
```

Then, in any repo: `c4mp init`, then `c4mp serve` to open the live map in your browser (`c4mp serve --link` prints its link again later). The command is `c4mp`; the old `c4pm` still works as an alias.

## What you get

### The zoomable map
C4 levels built from your code: system, containers, components, functions. Write the intended architecture as `.c4` plan files next to the code and `c4mp check` compares plan and code (done work with no code, code nobody planned, stubs, late work).

### Simulations
Walk a flow step by step over the map: which screens, components, records or functions each step touches, with captions and sample rows.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/sim-dark.gif">
  <img src="docs/media/sim.gif" alt="A simulation walking through the map" width="720">
</picture>

### The board
Tasks, features, issues and bugs (b-items) linked to the plan's c-items, with a kanban view, so each piece of work shows where in the architecture it lands.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/board-dark.png">
  <img src="docs/media/board.png" alt="The board" width="720">
</picture>

### IO and storage views
Besides the architecture view: the IO view (screens, regions, controls, commands, routes) and the storage view (stores, records and fields from the plan and your schema files, checked against each other).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/io-dark.png">
  <img src="docs/media/io.png" alt="The IO view" width="480">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/storage-dark.png">
  <img src="docs/media/storage.png" alt="The storage view" width="480">
</picture>

## VS Code extension

The plan, the board and the map inside VS Code, the findings of `c4mp check` in the Problems list, and the plan line above each function. It uses the `c4mp` you have installed (0.12.0 or newer). Install it from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=tgsoon2002.c4mp), search for **C4MP** in the Extensions view, or run

```
code --install-extension tgsoon2002.c4mp
```

More: [editors/vscode/README.md](editors/vscode/README.md).

## Use it with AI agents

- **MCP server:** `c4mp mcp --repo .` serves the code queries, `plan_show`, `check`, `status` and the simulation tools to an AI client. Put it in the client's MCP config.
- **Code queries:** `c4mp find`, `show`, `outline`, `deps`, `calls`, `callers` read the code through the same map, so an agent finds and traces code without grepping.
- **Live map:** `c4mp serve` shows the map in your browser and reloads it when code, plan or board change, so you watch what the agent changes.

The agent guide ships with the tool: [guide/ai.md](guide/ai.md).

## Languages

- **Built in:** TypeScript, JavaScript, Python, Rust, C#, PHP, C++ and Swift, in the programs you download and in c4mp
  built from this source. TypeScript and JavaScript are read by default; name the others, for example
  `--lang typescript,python`, or list them under `languages` in `.c4mp/config.json`.
- **With a language pack:** Go, Java, Ruby and C. A pack is a grammar plus the code that reads functions, classes, imports,
  calls and tests, installed per project and pinned in `.c4mp/languages.lock.json`.

Python, Rust, C#, PHP, C++ and Swift move to language packs in a later release. They work as before in this one, with a
one-line note; there is nothing to do now.

The packs are not on npm yet. For now build them from this repository (Node 20+) and add the folder:

```
git clone https://github.com/tgsoon2002/c4mp && cd c4mp && npm ci && npm run build
cd /path/to/your/project
c4mp languages add path:/path/to/c4mp/packs/go --repo .     # dry run; add --yes to write the config and the lock file
c4mp languages list --repo .                                # what this project reads, and from where
c4mp languages check --repo .                               # verify every pack (hashes, loads); exit 1 on a problem
```

A `path:` pack works on your machine only: each person who works on the project adds it again. A pack is code that runs with your rights: add only packs you trust. Details: [guide/ai.md](guide/ai.md), "Languages and
language packs". To write a pack for a new language, see [CONTRIBUTING.md](CONTRIBUTING.md).

## What's new in 0.14.0

- **`c4mp refs`** lists every place a function, class, type or value is defined, imported or used; for CSS classes, ids and `data-` attributes too.
- **Safer rename:** `c4mp edit rename` now renames classes, types and values (TypeScript, JavaScript, Python), C functions, and CSS classes, ids and `data-` attributes.
- **Search and replace:** `c4mp search` has `--word`, `--count` and `--files`; `c4mp edit replace-text` changes a text in many files, as a dry run first.
- **`c4mp update`** gets the newest version, and `c4mp --version` tells you when there is one.
- **`c4mp board renumber`** changes a task's id and repairs a board that has one id twice after a merge.
- **C,** as a language pack you build from this repository (not on npm yet): `c4mp languages add path:<folder>`; see [Languages](#languages).
- **C4MP Lite** has a new layout for phone and desktop, and a branch list in settings.
- **C4MP Lite** opens at once from a copy kept on your device, and has a calm background you can switch off.
- **Fixes:** Python `from pkg import mod`, renames in CommonJS files, double tap on phones, clearer file errors.

Every change, and older versions: [CHANGELOG.md](CHANGELOG.md).

## Licence

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). The name and logo are covered by [TRADEMARKS.md](TRADEMARKS.md).

## Contributing

Help is welcome, above all with **languages** (add a language pack, or improve one) and **color themes** (make your own and
share it). [CONTRIBUTING.md](CONTRIBUTING.md) shows how to do both.

## Security

See [SECURITY.md](SECURITY.md).
