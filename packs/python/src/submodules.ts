import * as path from 'path';
import type { ImportName, ImportRecord, ImportScan, PackHost, SubmoduleLinker, Tree } from './kit';
import { fromSpec, IMPORT_TYPES, importedNames, SCOPE_TYPES } from './calls';

const INIT = '__init__.py';
const isBare = (spec: string): boolean => /^\.+$/.test(spec);
/** The spec of `name` as a module: `pkg` + `mod` -> `pkg.mod`, `.` + `mod` -> `.mod`. */
const inner = (spec: string, name: string): string => (isBare(spec) ? spec + name : `${spec}.${name}`);
/** The spec the readers of imports and calls give the statement: a bare `from . import x` is read as `.x`. */
const writtenSpec = (n: ImportName): string => (isBare(n.spec) ? inner(n.spec, n.name) : n.spec);

/** Every name the import statements of a file take from a module or bind (b1306), in file order. */
export function createImportNames(host: PackHost): (tree: Tree) => ImportName[] {
  return (tree) => pythonImportNames(host, tree);
}

function pythonImportNames(host: PackHost, tree: Tree): ImportName[] {
  const nodePosition = host.nodePosition;
  const out: ImportName[] = [];
  for (const stmt of tree.rootNode.descendantsOfType(IMPORT_TYPES)) {
    let p = stmt.parent;
    while (p && !SCOPE_TYPES.has(p.type) && p.type !== 'class_definition') p = p.parent;
    const top = p === null;
    const line = stmt.startPosition.row + 1;
    for (const { local, imported, spec, name, bare } of importedNames(stmt)) {
      out.push({
        spec: bare ? spec.slice(0, spec.length - imported.length) : spec, name: name ? imported : '', line,
        ...(top && { bind: local.text }), ...(name && { at: nodePosition(name) }),
      });
    }
    if (stmt.namedChildren.some((c) => c.type === 'wildcard_import')) out.push({ spec: fromSpec(stmt), name: '*', line, ...(top && { bind: '*' }) });
  }
  return out;
}

/**
 * b1306: `from pkg import mod` names the file pkg/mod.py unless pkg/__init__.py binds `mod` itself (a def, a class, a
 * value, an import, or `from x import *` of a module that has it). `records` gives the import records of one statement,
 * `link` rewrites the bindings and name references that mean a module into namespace ones (`imported: '*'`, the spec of
 * the module), and a bare `from . import x` whose x is a name of __init__.py into a named one.
 */
export function createPythonSubmodules(scan: ImportScan): SubmoduleLinker {
  const fileOf = (from: string, spec: string): string | null => {
    const r = scan.resolve(from, spec);
    return r.status === 'internal' && r.target ? r.target : null;
  };

  const binds = (file: string, name: string, init: string, seen = new Set<string>()): boolean => {
    if (seen.has(file)) return false;
    seen.add(file);
    if (scan.declares(file, name)) return true;
    return scan.names(file).some((n) => {
      if (n.bind === name) return !(n.name === name && fileOf(file, n.spec) === init);   // `from . import mod`: the module itself
      if (n.name !== '*' || n.bind === undefined) return false;
      const target = fileOf(file, n.spec);
      return target !== null && binds(target, name, init, seen);
    });
  };

  const known = new Map<string, string | null>();
  /** The module file `name` of `from <spec> import <name>` means, null when it is a name in the file of `spec`. */
  const submoduleOf = (from: string, spec: string, name: string): string | null => {
    const key = `${from}\0${spec}\0${name}`;
    let found = known.get(key);
    if (found !== undefined) return found;
    found = null;
    const target = name === '' || name === '*' ? null : fileOf(from, inner(spec, name));
    if (target !== null) {
      const init = fileOf(from, spec);
      const at = init === null ? null : path.posix.dirname(init);
      const isModule = at === null
        ? [`${name}.py`, `${name}/${INIT}`].some((end) => target === end || target.endsWith(`/${end}`))
        : path.posix.basename(init!) === INIT && (target === path.posix.join(at, `${name}.py`) || target === path.posix.join(at, name, INIT));
      if (isModule && (init === null || init === from || !binds(init, name, init))) found = target;
    }
    known.set(key, found);
    return found;
  };

  return {
    records(file, raw) {
      const names = scan.names(file).filter((n) => n.line === raw.line && n.at && writtenSpec(n) === raw.spec);
      const base: ImportRecord = { ...raw, ...scan.resolve(file, raw.spec) };
      delete base.reason;
      if (names.length === 0) return [base];
      if (isBare(names[0].spec)) {
        const init = submoduleOf(file, names[0].spec, names[0].name) === null ? fileOf(file, names[0].spec) : null;
        return [init === null ? base : { ...raw, status: 'internal', target: init }];
      }
      const modules = new Map<string, ImportRecord>();
      for (const n of names) {
        const target = submoduleOf(file, n.spec, n.name);
        if (target !== null) modules.set(n.name, { ...raw, spec: inner(n.spec, n.name), status: 'internal', target });
      }
      // a package without __init__.py has no file of its own: the modules are the whole import
      const whole = base.status === 'internal' || names.some((n) => !modules.has(n.name));
      return [...(whole ? [base] : []), ...modules.values()];
    },
    link(fc) {
      const names = scan.names(fc.file).filter((n) => n.at);
      for (const b of fc.bindings) {
        const n = names.find((x) => x.bind === b.local && writtenSpec(x) === b.spec && (b.imported === '*' || b.imported === x.name));
        if (!n) continue;
        if (submoduleOf(fc.file, n.spec, n.name) !== null) {
          b.imported = '*';
          b.spec = inner(n.spec, n.name);
          delete b.at;
        } else if (isBare(n.spec) && fileOf(fc.file, n.spec) !== null) {
          b.imported = n.name;
          b.at = n.at;
        }
      }
      if (fc.nameRefs) fc.nameRefs = fc.nameRefs.flatMap((r) => {
        const { member, ...ref } = r;
        const n = r.from === undefined ? undefined : names.find((x) => writtenSpec(x) === r.from && x.name === (r.imported ?? r.name));
        if (!n || submoduleOf(fc.file, n.spec, n.name) === null) return [ref];
        if (r.at === 'import') return [];
        const from = inner(n.spec, n.name);
        return [member ? { ...member, at: r.at, from } : { ...ref, imported: '*', from }];
      }).sort((a, b) => a.line - b.line || a.column - b.column);
    },
  };
}
