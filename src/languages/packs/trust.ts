import type { PackLock } from './lock';

// Phase 39 LP-4a (b1056): THE trust policy for language packs, in one replaceable function.
//
// A pack is code that runs inside c4mp with the user's rights. Which packs may load is K's question Q4 (b1048). It is
// recorded with the LEAD DEFAULT of 3/12/2026 (K away; K may overturn); a different answer replaces decidePackTrust (and
// its tests in test/pack-loader.test.ts and test/pack-npm.test.ts), nothing else in the loader:
//
//   1. Only packs the project names load: the loader resolves only the entries of config `languages` (or --lang, env
//      C4MP_LANGUAGES). A pack that is only in the lock or only in the cache is never loaded. (Structural: the loader
//      calls this function only for named entries; `named` says how it was named.)
//   2. Built-in languages always load (they are part of c4mp; the loader does not ask this function).
//   3. A local folder (`path:<folder>`, or a bare id the lock maps to a path) loads.
//   4. An npm pack loads only when it is PINNED in the lock (b1048): every language it gives is locked to this pack
//      name and version with source "npm" and a sha512 `integrity`, and the integrity of the pack in the cache (the
//      tarball's, recorded when it was unpacked) equals the lock's. It is asked twice: BEFORE any download
//      (`integrity` null: may this entry be fetched at all? only if the lock pins it) and after the pack is in the
//      cache (`integrity` set: may it load?). An unlocked npm pack is never downloaded and never loaded;
//      `c4mp languages add <spec>` (LP-5) is the explicit act that writes the lock. A LOCKED pack missing from the cache
//      is downloaded by the scan (integrity-verified, one stderr line), or refused offline.
//   5. Its manifest validated and every grammar wasm matched the manifest's sha256 before this is asked (loader).
//   6. Once the project has a lock (.c4mp/languages.lock.json), every language the pack declares must be locked to this
//      pack (same name and version) and every grammar's sha256 must equal the lock's; a pack missing from an existing
//      lock is refused (`c4mp languages add`, LP-5, writes it). Without a lock, rule 5 is the only byte check.
//
// The function is pure: it gets the facts and returns null (load it) or the refusal text, which names the pack and
// the next step. It is asked BEFORE any pack code runs.

/** The facts the trust policy decides on. */
export interface PackTrustRequest {
  /** The config entry that named the pack, as written (`path:./packs/toy`, `toy`, `npm:@c4mp/lang-python`). */
  entry: string;
  /** Where the pack comes from: a local folder or npm. (Built-in languages never reach the policy.) */
  source: 'path' | 'npm';
  /** How the project named it: always 'config' today (config file, --lang or env; rule 1). */
  named: 'config';
  /** The pack's c4mp-pack.json name and version (an npm pack not fetched yet: the name and version the lock pins). */
  pack: string;
  version: string;
  /** The language ids the pack declares (its manifest). */
  languages: string[];
  /** Grammar name -> the sha256 of the wasm bytes as read from disk (already equal to the manifest's). */
  grammars: Record<string, string>;
  /** The project's lock, or null when it has none. */
  lock: PackLock | null;
  /** npm only: the tarball's `sha512-...` of the pack in the cache; null or omitted: not fetched yet (the download question). */
  integrity?: string | null;
}

/** Null when the pack may load; else the refusal (one line, naming the pack and the next step). */
export function decidePackTrust(req: PackTrustRequest): string | null {
  const who = req.version === '?' ? `pack ${req.pack}` : `pack ${req.pack} ${req.version}`;
  if (req.named !== 'config') return `${who}: not named in the project's languages; packs load only when the config or --lang names them`;
  if (req.source === 'npm') return decideNpm(req, who);
  if (req.lock === null) return null;
  for (const id of req.languages) {
    const locked = req.lock.languages[id];
    if (!locked) return `${who}: language '${id}' is not in the lock file languages.lock.json: run c4mp languages add ${req.entry}`;
    if (locked.pack !== req.pack || locked.version !== req.version) {
      return `${who}: the lock file pins '${id}' to ${locked.pack} ${locked.version}: run c4mp languages add ${req.entry} to change it`;
    }
    for (const [name, sha] of Object.entries(req.grammars)) {
      if (locked.grammars[name] !== sha) {
        return `${who} grammar ${name}: sha256 differs from the lock file languages.lock.json: run c4mp languages add ${req.entry} if the change is wanted`;
      }
    }
    for (const name of Object.keys(locked.grammars)) {
      if (!(name in req.grammars)) return `${who}: the lock file lists grammar ${name}, the pack has none by that name`;
    }
  }
  return null;
}

/** Rule 4: an npm pack is fetched and loaded only when the lock pins it (name, version, sha512, grammar sha256). */
function decideNpm(req: PackTrustRequest, who: string): string | null {
  const add = `run c4mp languages add ${req.entry}`;
  if (req.lock === null) return `${who}: npm packs load only when pinned in the lock file languages.lock.json, and this project has none: ${add}`;
  if (req.languages.length === 0) return `${who}: not pinned in the lock file languages.lock.json (it gives no language there): ${add}`;
  for (const id of req.languages) {
    const locked = req.lock.languages[id];
    if (!locked) return `${who}: language '${id}' is not pinned in the lock file languages.lock.json, so it is neither downloaded nor loaded: ${add}`;
    if (locked.source !== 'npm' || locked.pack !== req.pack || locked.version !== req.version) {
      return `${who}: the lock file pins '${id}' to ${locked.pack} ${locked.version} (${locked.source}): ${add} to change it`;
    }
    if (!locked.integrity) return `${who}: the lock file has no sha512 integrity for '${id}': ${add}`;
    if (req.integrity === null || req.integrity === undefined) continue;   // before the download: the pin is enough
    if (locked.integrity !== req.integrity) {
      return `${who}: integrity differs from the lock file languages.lock.json (the package was changed after it was locked): ${add} only if you know why`;
    }
    for (const [name, sha] of Object.entries(req.grammars)) {
      if (locked.grammars[name] !== sha) {
        return `${who} grammar ${name}: sha256 differs from the lock file languages.lock.json: ${add} if the change is wanted`;
      }
    }
    for (const name of Object.keys(locked.grammars)) {
      if (!(name in req.grammars)) return `${who}: the lock file lists grammar ${name}, the pack has none by that name`;
    }
  }
  return null;
}
