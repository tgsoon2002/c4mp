import type { LanguageDescriptor } from '../../../src/languages/define';
import { markTestCases } from '../../../src/languages/testCases';
import { detectTestRunner, testRunCommand } from '../../../src/languages/testRunner';
import type { Container } from '../../../src/types';
import { brief, loadRuby, makeRepo, outlineOf, withTree } from './helpers';

// b597 (LG-7): what the Ruby pack reads, construct by construct: outline, imports, resolver, calls, test cases, runner and
// the rename rules. Each block has "must match" and "must not match" rows.

let rb: LanguageDescriptor;
beforeAll(async () => { rb = await loadRuby(); });

describe('descriptor', () => {
  it('states the Ruby facts in one place', () => {
    expect(rb.id).toBe('ruby');
    expect(rb.extensions).toEqual(['.rb', '.rake', '.gemspec', '.ru']);
    expect(rb.lineComment).toEqual(['#']);
    expect(rb.manifests).toEqual({ Gemfile: 'Ruby (Bundler)', Rakefile: 'Ruby (Rake)' });
    expect(rb.suffixManifests).toEqual({ '.gemspec': 'Ruby (gem)' });
    expect(rb.ignoreDirs).toEqual(['tmp', 'log', 'coverage', '.bundle']);
    expect(rb.testFiles).toEqual(['**/*_test.rb', '**/test_*.rb', '**/*_spec.rb', '**/spec/']);
    expect(rb.outlineTypes).toBe(false);
    expect(rb.pack).toBe('@c4mp/lang-ruby@0.1.1');
  });

  it('its smoke snippet parses without error and has the wanted nodes', () => {
    const s = rb.smoke[0];
    withTree(rb, s.snippet, 'smoke.rb', (tree) => {
      expect(tree.rootNode.hasError).toBe(false);
      for (const type of s.want) expect(tree.rootNode.descendantsOfType(type).length).toBeGreaterThan(0);
    });
  });

  it('rename rules: method names may end in ? ! =, keywords, implicit names', () => {
    const id = rb.identifier!;
    for (const ok of ['x', '_x', 'empty?', 'save!', 'name=', 'Ünï', 'Foo1']) expect(id.rule.test(ok)).toBe(true);
    for (const bad of ['1x', 'a-b', 'a b', '', 'a.b', 'a?b']) expect(id.rule.test(bad)).toBe(false);
    expect(id.keywords).toEqual(expect.arrayContaining(['def', 'end', 'defined?', 'self', 'nil']));
    expect(id.keywords).not.toContain('puts');
    expect(['initialize', 'method_missing', 'respond_to_missing?', 'to_s', 'save'].map((n) => id.implicit!.test(n))).toEqual([true, true, true, true, false]);
  });
});

describe('outline', () => {
  it('b1191: special-global symbols (:$\', :$:, :$", :$;, :$@ ...) parse clean; lines and the rest of the file unchanged', () => {
    const code = [
      'module Specials',
      '  PERL = { :$\' => 1, :$: => 2, :$" => 3, :$; => 4, :$@ => 5 }',
      '  OTHERS = [:$\\, :$,, :$., :$$, :$?]',
      '  def backref = :$\'',
      '  def quoted = \'a:$\'',
      '  def plain = :$! # parses already',
      'end',
      '',
    ].join('\n');
    withTree(rb, code, 'a.rb', (tree) => expect(tree.rootNode.hasError).toBe(false));
    expect(brief(outlineOf(rb, code))).toEqual(['class Specials 1-7', 'method Specials.backref 4-4', 'method Specials.quoted 5-5', 'method Specials.plain 6-6']);
  });

  it('b1191: the rewrite touches error rows only and is kept only with fewer errors (a string ending in :$\' stays)', async () => {
    const { fixSpecialGlobalSymbols } = await import('../src/parse');
    const code = "a = :$'\nb = 'x:$'\nc = :$;\n";
    expect(fixSpecialGlobalSymbols(code, new Set([0]))).toBe("a = :$_\nb = 'x:$'\nc = :$;\n");
    expect(fixSpecialGlobalSymbols(code, new Set([2]))).toBe("a = :$'\nb = 'x:$'\nc = :$_\n");
    expect(fixSpecialGlobalSymbols(code, new Set())).toBe(code);
    expect(fixSpecialGlobalSymbols('f(a:$\')', new Set([0]))).toBe('f(a:$\')');   // a label and a global: not a symbol
    // a file with another error keeps the fixed tree when it has fewer errors, and the same element lines
    const broken = "class K\n  X = :$'\n  def m(\n  def n; end\nend\n";
    withTree(rb, broken, 'a.rb', (tree) => {
      expect(tree.rootNode.hasError).toBe(true);                    // def m( stays an error
      expect(tree.rootNode.text).toContain("X = :$_");               // the retry tree was kept (fewer errors)
    });
    expect(outlineOf(rb, broken).elements.map((e) => e.name)).toEqual(expect.arrayContaining(['K']));
    // a file whose only error is elsewhere keeps its own text (nothing to rewrite, parsed once)
    withTree(rb, "def m(\nend\n", 'a.rb', (tree) => expect(tree.rootNode.text).toBe("def m(\nend\n"));
  });

  it('modules and classes (flat last name), methods, singleton forms, top-level functions, repeats', () => {
    const o = outlineOf(rb, `module A
  class B < C
    def m; end
    def self.s; end
    def Other.t; end
    class << self
      def u; end
    end
    private
    def v = 1
    private def w; end
  end
  class D::E
    def m; end
  end
end
class A::B
  def m2; end
end
def top; end
`);
    expect(brief(o)).toEqual([
      'class A 1-16', 'class B 2-12', 'method B.m 3-3', 'method B.s 4-4', 'method Other.t 5-5', 'method B.u 7-7', 'method B.v 10-10', 'method B.w 11-11',
      'class E 13-15', 'method E.m 14-14', 'class B#2 17-19', 'method B.m2 18-18', 'function top 20-20',
    ]);
  });

  it('attr_*, Struct.new, Data.define, define_method, constants (generated members are methods)', () => {
    const o = outlineOf(rb, `class Box
  VERSION = 1
  attr_reader :a, :b
  attr_writer :c
  attr_accessor :d
  private attr_reader :e
  define_method(:dyn) { 1 }
  define_method(name) { 1 }
  alias_method :x, :a
end
Point = Struct.new(:x, :y) do
  def dist; end
end
Pair = Data.define(:l, :r)
Err = Class.new(StandardError)
TOP = 1
Foo::BAR = 2
`);
    expect(brief(o)).toEqual([
      'class Box 1-10', 'method Box.a 3-3', 'method Box.b 3-3', 'method Box.c= 4-4', 'method Box.d 5-5', 'method Box.d= 5-5', 'method Box.e 6-6', 'method Box.dyn 7-7',
      'class Point 11-13', 'method Point.x 11-11', 'method Point.x= 11-11', 'method Point.y 11-11', 'method Point.y= 11-11', 'method Point.dist 12-12',
      'class Pair 14-14', 'method Pair.l 14-14', 'method Pair.r 14-14', 'class Err 15-15',
    ]);
    expect((o.values ?? []).map((v) => v.name)).toEqual(['Box::VERSION', 'TOP', 'Foo::BAR']);
    // must not match: a computed define_method name, alias_method, a plain call
    expect(o.elements.map((e) => e.name)).not.toContain('Box.name');
  });

  it('module_function and extend self, ActiveSupport blocks, nested defs, the def of a method body', () => {
    const o = outlineOf(rb, `module U
  module_function
  def a; end
  def b
    def inner; end
  end
end
module V
  extend self
  def c; end
  class_methods do
    def d; end
  end
  included do
    def e; end
  end
end
`);
    expect(brief(o)).toEqual(['class U 1-7', 'method U.a 3-3', 'method U.b 4-6', 'class V 8-17', 'method V.c 10-10', 'method V.d 12-12', 'method V.e 15-15']);
    expect(o.nested?.map((n) => n.name)).toEqual(['U.b.inner']);
  });

  it('stubs: a lone raise NotImplementedError or "not implemented" is todo, another lone raise throws, empty is none', () => {
    const o = outlineOf(rb, `class S
  def a; raise NotImplementedError; end
  def b; raise NotImplementedError, "#{self.class}#b"; end
  def c; raise "TODO later"; end
  def d; raise ArgumentError, "bad"; end
  def e; end
  def f
    # TODO: write
  end
  def g; nil; end
  def h
    x = 1
    raise NotImplementedError
  end
end
`);
    expect(o.elements.filter((e) => e.kind === 'method').map((e) => `${e.name} ${e.stub ?? '-'}`)).toEqual([
      'S.a todo', 'S.b todo', 'S.c todo', 'S.d throws', 'S.e -', 'S.f todo', 'S.g -', 'S.h -',
    ]);
  });

  it('a file with a syntax error is outlined and flagged', () => {
    const o = outlineOf(rb, 'class A\n  def (\n  def ok; end\nend\n');
    expect(o.parseError).toBe(true);
    expect(outlineOf(rb, '').elements).toEqual([]);
  });
});

describe('imports', () => {
  const imports = (code: string) => withTree(rb, code, 'lib/a.rb', (tree) => rb.imports(tree).map((i) => i.spec));

  it('require, require_relative, load, autoload with a literal', () => {
    expect(imports(`require 'set'
require "json"
require_relative 'b/c'
require_relative "../x"
load 'tasks/x.rb'
autoload :Foo, 'foo/bar'
Kernel.require 'kern'
`)).toEqual(['set', 'json', './b/c', '../x', 'tasks/x.rb', 'foo/bar', 'kern']);
  });

  it('paths built from __dir__ and __FILE__ are read; computed paths are not imports', () => {
    expect(imports(`require File.expand_path('../x', __FILE__)
require File.expand_path('y', __dir__)
require File.join(__dir__, 'a', 'b')
require File.dirname(__FILE__) + '/z'
require "#{__dir__}/w"
require File.expand_path('../../lib/q', __FILE__)
`)).toEqual(['./x', './y', './a/b', './z', './w', '../lib/q']);
    expect(imports(`name = 'x'
require name
require "x/#{name}"
require File.join(root, 'x')
gem 'rack'
obj.require 'y'
x = require_relative
`)).toEqual([]);
  });

  it('a require inside a method or a rescue counts', () => {
    expect(imports("def f\n  require 'lazy'\nend\nbegin\n  require 'fast'\nrescue LoadError\nend\n")).toEqual(['lazy', 'fast']);
  });
});

describe('resolver', () => {
  const FILES = {
    'Gemfile': "source 'https://rubygems.org'\ngemspec\ngem 'rack'\ngem \"activesupport\"\n",
    'x.gemspec': "Gem::Specification.new do |s|\n  s.require_paths = ['lib', 'ext']\n  s.add_dependency 'nokogiri'\nend\n",
    'lib/x.rb': 'module X; end\n',
    'lib/x/a.rb': "require 'x'\nmodule X; class A; end; end\n",
    'ext/y.rb': 'module Y; end\n',
    'spec/spec_helper.rb': '',
    'spec/x/a_spec.rb': "require 'spec_helper'\n",
    'test/test_helper.rb': '',
    'app/models/user.rb': 'class User; end\n',
    'app/models/admin/user.rb': 'module Admin; class User; end; end\n',
    'app/models/admin/panel.rb': 'module Admin; class Panel; end; end\n',
    'app/lib/helper.rb': 'module Helper; end\n',
    'sub/lib/other.rb': 'module Other; end\n',
    'sub/sub.gemspec': 'Gem::Specification.new { |s| s.name = "sub" }\n',
  };
  const resolveIn = (from: string, specs: string[]) => {
    const repo = makeRepo(FILES);
    try {
      const resolve = rb.createResolver(repo.root, Object.keys(FILES).filter((f) => /\.(rb|gemspec)$/.test(f)).sort());
      return specs.map((s) => resolve(from, s));
    } finally { repo.cleanup(); }
  };

  it('relative specs from the file; load path: lib, gemspec require_paths, spec, test, the root, other gem roots', () => {
    const r = resolveIn('lib/x/a.rb', ['./../x', '../y', 'x', 'x/a', 'y', 'spec_helper', 'test_helper', 'spec/spec_helper', 'other', 'x.rb']);
    expect(r.map((x) => x.status === 'internal' ? x.target : x.status)).toEqual(
      ['lib/x.rb', 'unresolved', 'lib/x.rb', 'lib/x/a.rb', 'ext/y.rb', 'spec/spec_helper.rb', 'test/test_helper.rb', 'spec/spec_helper.rb', 'sub/lib/other.rb', 'lib/x.rb']);
  });

  it('standard library, gems of the Gemfile and gemspec are external; anything else is unresolved (never silently external)', () => {
    const r = resolveIn('lib/x/a.rb', ['set', 'net/http', 'json/add/core', 'rack/utils', 'active_support/core_ext', 'nokogiri', 'test/unit', 'rexml/document', 'nope', 'test/other']);
    expect(r.map((x) => x.status === 'external' ? `ext:${x.pkg}` : x.status)).toEqual(
      ['ext:set', 'ext:net/http', 'ext:json', 'ext:rack', 'ext:activesupport', 'ext:nokogiri', 'ext:test/unit', 'ext:rexml', 'unresolved', 'unresolved']);
  });

  it('const: specs: the files that declare the constant, by lexical lookup; core and gem constants are external', () => {
    const r = resolveIn('app/models/admin/panel.rb', ['const:User', 'const:Admin::User', 'const:::Helper', 'const:File', 'const:ActiveSupport::Cache', 'const:Nope', 'const:Helper']);
    expect(r.map((x) => x.status === 'internal' ? x.target : x.status === 'external' ? `ext:${x.pkg}` : x.status)).toEqual(
      ['app/models/admin/user.rb', 'app/models/admin/user.rb', 'unresolved', 'ext:ruby', 'ext:activesupport', 'unresolved', 'app/lib/helper.rb']);
    // from a file outside module Admin, a bare `User` is the top-level one, and `Panel` (declared only as Admin::Panel) is not reachable
    const out = resolveIn('lib/x.rb', ['const:User', 'const:Panel', 'const:Admin::Panel']);
    expect(out.map((x) => x.status === 'internal' ? x.target : x.status)).toEqual(['app/models/user.rb', 'unresolved', 'app/models/admin/panel.rb']);
  });
});

describe('calls', () => {
  const callsOf = (code: string, file = 'a.rb') => withTree(rb, code, file, (tree) => {
    const outline = rb.outline(tree, file, code);
    const fc = rb.calls!(tree, outline);
    return { fc, calls: fc.calls.map((c) => `${c.caller}: ${c.callee}`) };
  });

  it('receivers: self, constants, new, variables typed only by Const.new, unqualified calls', () => {
    const { fc, calls } = callsOf(`class Order
  def initialize; end
  def total; end
  def add(x)
    self.total
    total()
    helper x
    puts x
    Line.new(1)
    Order.new
    Util::Math.sqrt(2)
    line = Line.new(1)
    line.price
    other.price
    @rep = Repo.new
    @rep.save
    File.join('a')
  end
  def self.build; new.tap { |o| o.total }; end
end
def top; top2(1); end
`);
    expect(calls).toEqual([
      'Order.add: this.total', 'Order.add: this.total', 'Order.add: helper', 'Order.add: puts', 'Order.add: Line.initialize', 'Order.add: Order.initialize',
      'Order.add: Util::Math.sqrt', 'Order.add: Line.initialize', 'Order.add: line.price', 'Order.add: other.price', 'Order.add: Repo.initialize', 'Order.add: @rep.save',
      'Order.add: File.join', 'Order.build: new.tap', 'Order.build: o.total', 'top: top2',
    ].map((c) => c).filter(() => true));
    expect(fc.instances.map((i) => `${i.name}=${i.className}`).sort()).toEqual(['@rep=Repo', 'line=Line']);
    const specs = fc.bindings.filter((b) => b.byResolver).map((b) => `${b.local}:${b.spec}`).sort();
    expect(specs).toEqual(['File:const:File', 'Line:const:Line', 'Repo:const:Repo', 'Util::Math:const:Util::Math']);
    expect(fc.bindings.find((b) => b.local === 'puts')?.external).toBe(true);
  });

  it('a variable with another binding anywhere in the file is not typed', () => {
    const { fc } = callsOf(`def a; x = Foo.new; x.m; end
def b(x); x.m; end
def c; y = Foo.new; y.m; end
def d; z = Foo.new; z = Bar.new; z.m; end
`);
    expect(fc.instances.map((i) => `${i.name}=${i.className}`)).toEqual(['y=Foo']);
  });

  it('class method versus instance method: an instance-only method is no class method, a collision gets the exact name', () => {
    const { calls } = callsOf(`class K
  def self.call; new.call; end
  def call; end
  def inst; end
  def self.go; end
  def use
    k = K.new
    k.call
    K.call
    K.inst
    K.go
    K.nope
  end
end
`);
    expect(calls).toContain('K.use: k.call#2');   // the instance method is the second `K.call`
    expect(calls).toContain('K.use: K.call');     // the class method is the first
    expect(calls).toContain('K.use: K::inst');    // instance-only: kept unresolvable
  });

  it('super reaches the superclass method only for a plain superclass without mixins; send with a literal; requires are no calls', () => {
    const { calls } = callsOf(`require 'x'
class A < B
  def m; super; end
  def n(a); super(a); end
  def o; send(:p); obj.public_send("q"); obj.send(name); end
end
class C < D
  include M
  def m; super; end
end
`);
    expect(calls).toEqual(['A.m: B.m', 'A.n: B.n', 'A.o: p', 'A.o: obj.q', 'A.o: obj.send', '<module>: include', 'C.m: null']);
  });

  it('let and subject typed by Const.new; blocks belong to the enclosing method', () => {
    const { fc, calls } = callsOf(`describe Order do
  let(:order) { Order.new }
  subject { Cart.new }
  it "x" do
    order.total
    [1].each { |i| helper(i) }
  end
end
`);
    expect(fc.instances.map((i) => `${i.name}=${i.className}`).sort()).toEqual(['order=Order', 'subject=Cart']);
    expect(calls).toContain('<module>: Order.initialize');
  });
});

describe('test cases', () => {
  const cases = (code: string, file = 'spec/a_spec.rb') => withTree(rb, code, file, (tree) => {
    const outline = rb.outline(tree, file, code);
    const full = rb.tests!(tree, outline);
    markTestCases(full, code, rb.testCases!);
    return full;
  });

  it('RSpec: describe/context chains joined with the separator, one-liners, metadata, hooks as blocks', () => {
    const o = cases(`RSpec.describe Foo, type: :model do
  before { x }
  context "when empty" do
    it "works" do; end
    specify { expect(1).to eq(1) }
  end
  describe "#bar" do
    it "a" do; end
    it "a" do; end
  end
  after(:all) { y }
end
`);
    expect(o.elements.filter((e) => e.kind === 'test').map((e) => e.name)).toEqual([
      'Foo › when empty › works', 'Foo › when empty › expect(1).to eq(1)', 'Foo › #bar › a', 'Foo › #bar › a (2)',
    ]);
    expect(o.testBlocks!.map((b) => `${b.kind}:${b.name}`)).toEqual(['describe:Foo', 'beforeEach:Foo', 'describe:Foo › when empty', 'describe:Foo › #bar', 'afterAll:Foo']);
  });

  it('Minitest: test_x methods and test "x" macros are cases of the class; helpers and setup are not', () => {
    const o = cases(`class FooTest < ActiveSupport::TestCase
  def setup; end
  def test_one; end
  def helper_two; end
  test "does a thing" do
  end
end
`, 'test/foo_test.rb');
    expect(o.elements.filter((e) => e.kind === 'test').map((e) => e.name)).toEqual(['FooTest.test_one', 'FooTest.test_does_a_thing']);
    expect(o.elements.filter((e) => e.kind === 'method').map((e) => e.name)).toEqual(['FooTest.setup', 'FooTest.helper_two']);
  });

  it('must not match: it/describe called on another object, a test word outside a class, cases inside a case', () => {
    const o = cases(`obj.it "x" do; end
test "y" do; end
describe "z" do
  it "w" do
    it "nested" do; end
  end
end
`);
    expect(o.elements.filter((e) => e.kind === 'test').map((e) => e.name)).toEqual(['z › w']);
  });
});

describe('test runner', () => {
  const container = (): Container => ({ id: 'c', name: 'c', path: '.', tech: 'Ruby (Bundler)', manifest: 'Gemfile' });
  const run = (files: Record<string, string>, file: string, name: string) => {
    const repo = makeRepo(files);
    try {
      const r = detectTestRunner(repo.root, container(), 'ruby');
      return { id: r.id, cmd: testRunCommand(r, file, name)?.command };
    } finally { repo.cleanup(); }
  };

  it('RSpec by .rspec or the Gemfile; the full description is the name, no space before #method', () => {
    expect(run({ '.rspec': '' }, 'spec/a_spec.rb', 'Foo › #bar › does x')).toEqual({ id: 'rspec', cmd: 'bundle exec rspec "spec/a_spec.rb" -e "Foo#bar does x"' });
    expect(run({ Gemfile: "gem 'rspec'" }, 'spec/a_spec.rb', 'a › b')).toEqual({ id: 'rspec', cmd: 'bundle exec rspec "spec/a_spec.rb" -e "a b"' });
  });

  it('Rails by the Gemfile, Minitest by any Gemfile, gemspec or Rakefile, the method name after the class', () => {
    expect(run({ Gemfile: "gem 'rails'" }, 'test/a_test.rb', 'FooTest.test_x')).toEqual({ id: 'rails', cmd: 'bin/rails test "test/a_test.rb" -n "test_x"' });
    expect(run({ Gemfile: "gem 'minitest'" }, 'test/a_test.rb', 'FooTest.test_x')).toEqual({ id: 'minitest', cmd: 'ruby -Ilib -Itest "test/a_test.rb" -n "test_x"' });
    expect(run({ Rakefile: '' }, 'test/a_test.rb', 'FooTest.test_x').id).toBe('minitest');
  });

  it('no runner without a Ruby container file', () => {
    expect(run({ 'README.md': '' }, 'test/a_test.rb', 'FooTest.test_x')).toEqual({ id: null, cmd: undefined });
  });
});
