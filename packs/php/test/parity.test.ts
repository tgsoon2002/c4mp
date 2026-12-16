import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { phpHandler } from '../../../src/languages/php';
import { releaseTree } from '../../../src/languages/treesitter';
import { markTestCases } from '../../../src/languages/testCases';
import type { LanguageDescriptor } from '../../../src/languages/define';
import type { FileOutline } from '../../../src/types';

// LP-8c (b1063): the PHP pack must give, for every PHP file, what the built-in handler gives, byte for byte: the
// descriptor, the outline, the raw imports, each resolve result, the calls and the marked test cases. The test runner
// and the whole pipeline are compared in pack-only.test.ts (a run where the built-in php is not registered) and
// golden.test.ts. A change to one of the two copies without the other fails here.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');

/** Folders that are a repo root for the resolver, with every .php / .phtml file in them (repo-relative, `/`). */
function phpRoots(): { root: string; files: string[] }[] {
  const walk = (root: string, dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'vendor' ? [] : walk(root, full);
    return /\.(?:php|phtml)$/.test(e.name) ? [path.relative(root, full).split(path.sep).join('/')] : [];
  });
  const roots = [path.join(FIXTURES, 'phpshop'), path.join(FIXTURES, 'phpcalls'), path.join(FIXTURES, 'phplegacy'),
    path.join(PACK, 'test', 'fixtures', 'odd'),   // odd files (copied from the b541 corpus): half written, minified, merge conflict, no open tag, 2000 nested blocks
  ].filter((r) => fs.existsSync(r));
  return roots.map((root) => ({ root, files: walk(root, root).sort() }));
}

/** PHP that uses every construct the readers have a rule for (namespaces, uses, classes, traits, enums, stubs, calls, requires). */
const SYNTHETIC = `<?php
namespace Shop\\Models;

use Lib\\{A, B as C, function f1, const K1};
use function Lib\\helper;
use function Lib\\{g1, g2 as g3};
use Psr\\Log\\LoggerInterface;
use Shop\\Util as U;

require __DIR__ . '/../a.php';
require_once dirname(__DIR__) . "/b.php";
include 'c.php';
include $dyn . ".php";

interface Payable { public function pay(float $a): bool; }
trait Loggable { public function log(string $m): void { echo $m; $this->flush(); } private function flush() {} }
enum Status: string { case Open = 'o'; public function label(): string { return ucfirst($this->value); } }
abstract class Base { public function __construct(protected string $name = 'b') {} public static function boot(): void {} }
final class Order extends Base implements Payable
{
    use Loggable;
    private ?Tax $tax = null;
    public static Logger|null $log = null;
    public function __construct(private int $id, protected readonly ?Money $m = null, int $n = 0)
    {
        parent::__construct('order');
        $this->tax = new Tax();
        $this->tax->rate();
    }
    public function pay(float $amount): bool { return $amount >= $this->total() && self::free() instanceof Order; }
    public function total(): float { return $this->m?->amount() ?? helper($this->id); }
    public static function free(): self { return new self(0); }
    public function copy(): static { return new static(1); }
    public function refund(): void { throw new \\Exception('no'); }
    public function make(): Order { return (new Order(2))->copy(); }
    public function run(Payable|Tax $u, LoggerInterface $l, C $c, $loose, \\Lib\\A $q)
    {
        $a = new A(); $b = A::make(); $d = $this->make(); $e = clone $a;
        $a->go(); $b->go(); $d->go(); $e->go(); $l->info('x'); $c->go(); $q->go(); $loose->go();
        $this->tax->rate(); $this->log('x'); static::boot(); U\\fmt(1); \\strlen('x'); f1(); g1(); g3(); h();
        $fn = fn (Order $o) => $o->total(); $cb = function () use ($a) { return $a->go() + $this->total(); };
        $obj = new class { public function z() { return $this->y(); } };
        $name = 'go'; $a->$name(); $loose(); call_user_func([$a, 'go']); isset($a); new $name; A::$prop(); A::{'x'}();
        foreach ($this->all() as $item) { $item->go(); }
        return $a?->go();
    }
}
function make_order(int $id): Order { return new Order($id); }
if (!function_exists('shim')) { function shim() { return make_order(1); } }
`;

/** Braced namespaces, a global block, a function declared in one namespace and called from another. */
const BRACED = `<?php
namespace A\\B {
    use Lib\\T;
    function in_a() { T::go(); in_b(); \\C\\in_c(); }
    class K { function m() { self::s(); return new K(); } static function s() {} }
}
namespace C {
    function in_c() { \\A\\B\\in_a(); namespace\\in_c(); }
}
namespace {
    function in_global() { in_c(); \\strlen('x'); }
}
`;

type Shaped = unknown;
const kindOf = (v: unknown): string => Object.prototype.toString.call(v).slice(8, -1);
/** A descriptor as comparable text: regexes as their source and flags, functions as a marker. */
function shape(d: LanguageDescriptor, sampleNames: string[]): Shaped {
  const text = JSON.stringify(d, (_k, v) => (kindOf(v) === 'RegExp' ? String(v) : typeof v === 'function' ? 'fn' : v), 2);
  const nameFn = d.testRunner?.name;
  return { text, names: nameFn ? sampleNames.map((n) => nameFn(n)) : null };
}

function loadPack(): LanguageDescriptor {
  const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
  if ('problems' in res) throw new Error(res.problems.join('\n'));
  expect(res.descriptors).toHaveLength(1);
  return res.descriptors[0];
}

describe('the descriptor of the pack equals the built-in one', () => {
  it('every field, regexes and runner names included; only `pack` differs', () => {
    const pack = loadPack();
    expect(pack.pack).toBe('@c4mp/lang-php@0.1.0');
    expect(phpHandler.pack).toBeUndefined();
    const { pack: _tag, ...rest } = pack;
    const names = ['tests.total_doubles', 'a.b.c', 'plain', 'x (2)'];
    expect(shape(rest as LanguageDescriptor, names)).toEqual(shape(phpHandler, names));
    expect(Object.keys(rest).sort()).toEqual(Object.keys(phpHandler).sort());
    // the hooks the built-in has, the pack has (a function-valued field is the same name, not the same function)
    for (const key of Object.keys(phpHandler) as (keyof LanguageDescriptor)[]) {
      expect(typeof pack[key]).toBe(typeof phpHandler[key]);
    }
  });
});

describe('every PHP file: outline, imports, resolve, calls, test cases', () => {
  const pack = loadPack();
  const roots = phpRoots();
  const inputs: { name: string; root: string; file: string; code: string; files: string[] }[] = [];
  for (const r of roots) {
    for (const f of r.files) inputs.push({ name: `${path.basename(r.root)}/${f}`, root: r.root, file: f, code: fs.readFileSync(path.join(r.root, f), 'utf8'), files: r.files });
  }
  const home = roots.find((r) => path.basename(r.root) === 'phpcalls')!;   // a composer.json with PSR-4 and `autoload.files`
  inputs.push({ name: 'synthetic', root: home.root, file: 'src/Models/Synthetic.php', code: SYNTHETIC, files: [...home.files, 'src/Models/Synthetic.php'] });
  inputs.push({ name: 'synthetic with CRLF and a tab', root: home.root, file: 'src/Models/Crlf.php', code: SYNTHETIC.replace(/\n/g, '\r\n').replace('    public function pay', '\tpublic function pay'), files: [...home.files, 'src/Models/Crlf.php'] });
  inputs.push({ name: 'braced namespaces', root: home.root, file: 'src/Braced.php', code: BRACED, files: [...home.files, 'src/Braced.php'] });
  inputs.push({ name: 'syntax error', root: home.root, file: 'src/Broken.php', code: '<?php\nclass A extends {\n  function f($x, ) {\n   $a = [1,\n  new B(\nuse X\\{Y,\n', files: home.files });
  inputs.push({ name: 'empty', root: home.root, file: 'src/Empty.php', code: '', files: home.files });
  inputs.push({ name: 'html only', root: home.root, file: 'src/page.phtml', code: '<html><body>no php</body></html>\n', files: home.files });
  inputs.push({ name: 'html around php', root: home.root, file: 'src/tpl.phtml', code: '<ul><?php foreach ($xs as $x): ?><li><?= money($x) ?></li><?php endforeach; ?></ul>\n<?php function tpl_helper() { return slug("a"); }\n', files: [...home.files, 'src/tpl.phtml'] });

  it('has the files of the fixtures and the corpus', () => {
    expect(inputs.length).toBeGreaterThanOrEqual(30);
    expect(inputs.map((i) => i.name)).toEqual(expect.arrayContaining(['phpshop/src/Models/Order.php', 'phpshop/views/list.php', 'phpcalls/src/Services/Billing.php', 'phplegacy/views/page.phtml', 'odd/oop.php', 'synthetic']));
  });

  const run = (d: LanguageDescriptor, i: (typeof inputs)[number]) => {
    const tree = d.parse(i.code, i.file);
    try {
      const outline = d.outline(tree, i.file, i.code);
      const imports = d.imports(tree);
      const calls = d.calls!(tree, outline);
      const cases: FileOutline = JSON.parse(JSON.stringify(outline));
      const marked = markTestCases(cases, i.code, d.testCases!);
      const resolve = d.createResolver(i.root, i.files);
      // the spec forms the resolver knows: namespaces (PSR-4, package), paths, dynamic text, and the names the calls reader asks for
      const specs = [...new Set([...imports.map((x) => x.spec), 'Shop\\Models\\Order', 'Shop\\Missing', 'Psr\\Log\\LoggerInterface', 'Lib\\A', 'Order', 'a.php', './b.php', '../c.php', '/abs.php', '$x . ".php"',
        'class Shop\\Models\\Order', 'class Shop\\Nope', 'class Database', 'class Util', 'class Lib\\Tool', 'function money', 'function slug @ Shop', 'function Shop\\Models\\make_order', 'function Shop\\Util\\fmt',
        'function Shop\\Util\\nope', 'function Vendor\\Lib\\nope', 'function clean_text @ ', 'function dupe @ ', 'function tpl_helper @ Shop', 'function nothing @ Shop'])];
      const resolved = specs.map((spec) => [spec, resolve(i.file, spec)]);
      return JSON.stringify({ outline, imports, calls, marked, cases: cases.elements.map((e) => `${e.kind} ${e.name}`), resolved }, null, 1);
    } finally {
      releaseTree(tree);
    }
  };

  it.each(inputs.map((i) => [i.name, i] as const))('%s', (_name, i) => {
    const a = run(phpHandler, i);
    expect(run(pack, i)).toBe(a);
    expect(a.length).toBeGreaterThan(20);
  });

  it('the synthetic file reads as much as it should (the comparison is not empty)', () => {
    const i = inputs.find((x) => x.name === 'synthetic')!;
    const out = JSON.parse(run(pack, i));
    const names = out.outline.elements.map((e: { name: string }) => e.name);
    expect(names).toEqual(expect.arrayContaining(['Payable', 'Loggable', 'Loggable.log', 'Status', 'Base', 'Order', 'Order.pay', 'Order.free', 'Order.refund', 'make_order', 'shim']));
    expect(out.outline.elements.some((e: { stub?: string }) => e.stub !== undefined)).toBe(true);
    expect(out.imports.length).toBeGreaterThan(10);
    expect(out.calls.calls.length).toBeGreaterThan(40);
    expect(out.calls.bindings.length).toBeGreaterThan(8);
    expect(out.calls.instances.length).toBeGreaterThan(4);
    const callees = out.calls.calls.map((c: { callee: string | null }) => c.callee);
    expect(callees).toEqual(expect.arrayContaining(['this.total', 'this.__construct', 'Base.__construct', 'this.boot', '$a.go', 'helper', 'strlen', 'Order.copy']));
    expect(callees).toContain(null);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'unresolved')).toBe(true);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'external')).toBe(true);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'internal')).toBe(true);
  });

  it('the resolver answers the names the calls reader asks for: PSR-4 first, then the one file of the repo that declares the name', () => {
    const calls = inputs.find((x) => x.name === 'phpcalls/src/Services/Billing.php')!;
    const resolve = pack.createResolver(calls.root, calls.files);
    expect(resolve(calls.file, 'class Shop\\Models\\Order')).toMatchObject({ status: 'internal', target: 'src/Models/Order.php' });
    expect(resolve(calls.file, 'function Shop\\Util\\fmt')).toMatchObject({ status: 'internal', target: 'src/Util/functions.php' });
    expect(resolve(calls.file, 'function money @ Shop\\Services')).toMatchObject({ status: 'internal', target: 'src/helpers.php' });
    expect(resolve(calls.file, 'function Shop\\Util\\missing')).toMatchObject({ status: 'unresolved' });
    expect(resolve(calls.file, 'function Vendor\\Pkg\\f')).toMatchObject({ status: 'external', pkg: 'Vendor' });
    const legacy = inputs.find((x) => x.name === 'phplegacy/index.php')!;
    const rl = pack.createResolver(legacy.root, legacy.files);
    expect(rl(legacy.file, 'class Database')).toMatchObject({ status: 'internal', target: 'lib/db.php' });
    expect(rl(legacy.file, 'function dupe @ ')).toMatchObject({ status: 'unresolved' });   // two files declare it
  });
});
