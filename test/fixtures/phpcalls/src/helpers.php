<?php

// global functions, loaded by composer `autoload.files`
function money(float $amount): string
{
    return number_format($amount, 2);
}

function slug(string $s): string
{
    return strtolower($s);
}
