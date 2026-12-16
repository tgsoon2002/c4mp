<?php

function clean_text(string $s): string
{
    return trim($s);
}

class Util
{
    public static function trim_all(array $xs): array
    {
        return array_map('clean_text', $xs);
    }
}
