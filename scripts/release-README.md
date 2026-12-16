# c4mp <version> release

Install in 3 steps:

1. Unzip this release.
2. `cd` into the unzipped folder and run `bash release-install.sh`.
   - If a c4mp with a different version is already installed, the script shows the old and new versions and asks `Replace existing c4mp <old> with <new>? [y/N]`. Type `y` to replace; anything else leaves it unchanged.
   - If it is the same version, it says `Already installed` and changes nothing.
3. Open a new terminal and run `c4mp --version`.

Notes:

- Needs Node 20+.
- The script writes only inside this folder and npm's global link. It never uses sudo.
- No `npm install` is needed (node_modules is included).
- `C4MP_ASSUME_YES=1 bash release-install.sh` skips the question (needed when not run from a terminal). The old name `C4PM_ASSUME_YES` still works.
- On `FAIL`, open an issue with the printed text: https://github.com/tgsoon2002/c4mp/issues
- Check the language grammars on this machine: `node scripts/grammar-smoke.js`; open an issue with the output if a line says FAIL. This zip reads TypeScript/JavaScript, Python, Rust, C#, PHP, C++ and Swift; other languages are language packs.

VS Code extension: the release folder (beside this zip) also holds `c4mp-vscode-<version>.vsix`. Install it with `code --install-extension c4mp-vscode-<version>.vsix`. It carries no c4mp program: install c4mp first (the steps above), then the extension finds it on PATH.

For the commands, run c4mp --help.
