import { runSnapshot } from '../../../src/pipeline';
import { callIndex } from '../../../src/callGraph/callResolve';
import { loadJava, makeRepo } from './helpers';

// b1130 (LG-2c): the Java package scope (descriptor field `packageScope`): top-level types of one package of one module see
// each other without an import. Each rule has a "must resolve" and a "must stay unresolved" case.

beforeAll(async () => { await loadJava(); });

function verdicts(files: Record<string, string>): Record<string, string> {
  const repo = makeRepo(files);
  try {
    const snap = runSnapshot({ repo: repo.root, write: false, quiet: true, collectCalls: true, config: { languages: ['java'], ignore: ['.none'] } });
    const out: Record<string, string> = {};
    for (const s of callIndex(snap).sites) out[`${s.file}: ${s.caller} -> ${s.callee}`] = s.verdict.kind === 'edge' ? `${s.verdict.file}#${s.verdict.name}` : s.verdict.kind;
    return out;
  } finally { repo.cleanup(); }
}

const M = 'm/src/main/java/a/';
const T = 'm/src/test/java/a/';

describe('java package scope', () => {
  it('Type.m(), new Type() and a typed variable reach a top-level type of the same package without an import', () => {
    const v = verdicts({
      [`${M}Caller.java`]: 'package a;\n\nclass Caller {\n  void run() { Util.help(); Util u = new Util(); u.inst(); }\n}\n',
      [`${M}Util.java`]: 'package a;\n\nclass Util {\n  Util() {}\n  static void help() {}\n  void inst() {}\n}\n',
    });
    expect(v[`${M}Caller.java: Caller.run -> Util.help`]).toBe(`${M}Util.java#Util.help`);
    expect(v[`${M}Caller.java: Caller.run -> Util.Util`]).toBe(`${M}Util.java#Util.Util`);
    expect(v[`${M}Caller.java: Caller.run -> Util.inst`]).toBe(`${M}Util.java#Util.inst`);
  });

  it('another package, another module, a nested type and an ambiguous top-level name stay unresolved', () => {
    const v = verdicts({
      [`${M}Caller.java`]: 'package a;\n\nclass Caller {\n  void run() { Far.f(); Other.o(); Inner.i(); Twice.t(); }\n}\n',
      'm/src/main/java/b/Far.java': 'package b;\n\npublic class Far { public static void f() {} }\n',
      'n/src/main/java/a/Other.java': 'package a;\n\nclass Other { static void o() {} }\n',
      [`${M}Holder.java`]: 'package a;\n\nclass Holder {\n  static class Inner { static void i() {} }\n}\n',
      [`${M}Twice.java`]: 'package a;\n\nclass Twice { static void t() {} }\n',
      'm/src/main/java/a/x/Twice.java': 'package a;\n\nclass Twice { static void t() {} }\n',
    });
    expect(v[`${M}Caller.java: Caller.run -> Far.f`]).toBe('unresolved');
    expect(v[`${M}Caller.java: Caller.run -> Other.o`]).toBe('unresolved');
    expect(v[`${M}Caller.java: Caller.run -> Inner.i`]).toBe('unresolved');
    expect(v[`${M}Caller.java: Caller.run -> Twice.t`]).toBe('unresolved');
  });

  it('test code sees main of the same package, main never sees a test class', () => {
    const v = verdicts({
      [`${M}Lib.java`]: 'package a;\n\nclass Lib { static void l() {} void m() { Fixture.f(); } }\n',
      [`${T}LibTest.java`]: 'package a;\n\nclass LibTest { void t() { Lib.l(); Fixture.f(); } }\n',
      [`${T}Fixture.java`]: 'package a;\n\nclass Fixture { static void f() {} }\n',
    });
    expect(v[`${T}LibTest.java: LibTest.t -> Lib.l`]).toBe(`${M}Lib.java#Lib.l`);
    expect(v[`${T}LibTest.java: LibTest.t -> Fixture.f`]).toBe(`${T}Fixture.java#Fixture.f`);
    expect(v[`${M}Lib.java: Lib.m -> Fixture.f`]).toBe('unresolved');
  });

  it('a single-type import wins over the package, and a java.lang type stays external', () => {
    const v = verdicts({
      [`${M}Caller.java`]: 'package a;\n\nimport c.Imp;\n\nclass Caller {\n  void run() { Imp.f(); Math.abs(1); }\n}\n',
      'm/src/main/java/c/Imp.java': 'package c;\n\npublic class Imp { public static void f() {} }\n',
      [`${M}Imp.java`]: 'package a;\n\nclass Imp { static void f() {} }\n',
    });
    expect(v[`${M}Caller.java: Caller.run -> Imp.f`]).toBe('m/src/main/java/c/Imp.java#Imp.f');
    expect(v[`${M}Caller.java: Caller.run -> Math.abs`]).toBe('external');
  });
});
