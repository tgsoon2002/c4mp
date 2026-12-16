<?php

require __DIR__ . '/lib/db.php';
require_once 'lib/util.php';

$db = new Database();
$db->query('select 1');
echo clean_text(' a ');
Util::trim_all(['a']);
dupe();
include 'views/page.phtml';
