import * as fs from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';
import type { WatchFn } from '../../src/watch';

// b1214: an fs.watch stand-in for watcher tests (WatchTuning.watch, startProjectWatch tuning). Real fs.watch is refused
// in some sandboxes (it opens, then emits EMFILE and never an event), and its timing varies by OS. This one reads the
// folder every `intervalMs` and emits what fs.watch would: ('rename' | 'change', path relative to the watched folder)
// for every file and folder added, changed or gone, dot folders and node_modules included (the watcher's own filter
// must drop those). Not recursive: only the entries directly in the folder. close() stops it.

type Entry = { kind: 'dir' | 'file'; sig: string };

function readTree(dir: string, recursive: boolean): Map<string, Entry> {
  const out = new Map<string, Entry>();
  const walk = (abs: string, rel: string): void => {
    let names: string[];
    try { names = fs.readdirSync(abs); } catch { return; }
    for (const name of names) {
      const a = path.join(abs, name);
      const r = rel ? path.join(rel, name) : name;
      let st: fs.Stats;
      try { st = fs.statSync(a); } catch { continue; }
      if (st.isDirectory()) {
        out.set(r, { kind: 'dir', sig: 'dir' });
        if (recursive) walk(a, r);
      } else {
        out.set(r, { kind: 'file', sig: `${st.mtimeMs}:${st.size}` });
      }
    }
  };
  walk(dir, '');
  return out;
}

/** A WatchFn that polls each watched folder every `intervalMs` (default 20) and emits fs.watch-like events. */
export function simulatedWatch(intervalMs = 20): WatchFn {
  return (dir, options, listener) => {
    const w = new EventEmitter();
    let seen = readTree(dir, options.recursive);
    const timer = setInterval(() => {
      const now = readTree(dir, options.recursive);
      for (const [rel, e] of now) {
        const before = seen.get(rel);
        if (!before) listener('rename', rel);
        else if (before.sig !== e.sig) listener('change', rel);
      }
      for (const rel of seen.keys()) if (!now.has(rel)) listener('rename', rel);
      seen = now;
    }, intervalMs);
    return Object.assign(w, { close: () => clearInterval(timer) }) as unknown as fs.FSWatcher;
  };
}
