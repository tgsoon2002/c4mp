<?php
namespace App\Http;
use Foo\Bar as Baz;
interface IFace { public function go(): void; }
trait T1 { public function hello() { return 1; } }
enum Suit: string { case H = 'h'; public function label(): string { return 'x'; } }
#[Attribute(Attribute::TARGET_CLASS)]
final class Ctl implements IFace {
    use T1;
    public function index(?int $a = null, int ...$rest): static { $f = fn($x) => $x * 2; $g = function() use ($a) { return $a; }; return $this; }
    public function go(): void { $o = new class { public function anon() {} }; }
    public static function make(): self { return new self(); }
}
function standalone(array|string $x): never { throw new \Exception('x'); }
