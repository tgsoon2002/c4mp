<html><body>
<?php function tpl($x) { return <<<EOT
  {$x} text with function fake() {}
  EOT; } ?>
<p><?= tpl(1) ?></p>
<?php
$n = <<<'NOW'
function nowdoc_fake() {}
NOW;
function after() { return 1; }
?>
trailing html
