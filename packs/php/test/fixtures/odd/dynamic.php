<?php
class Magic { public function __call($n, $a) { return $$n; } public function __get($n) { return undefined; } }
function outer() { function inner() { return 1; } goto end; end: return static fn() => 1; }
