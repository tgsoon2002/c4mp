<?php

namespace Shop\Facades;

class Cache
{
    public static function __callStatic(string $name, array $args)
    {
        return null;
    }
}
