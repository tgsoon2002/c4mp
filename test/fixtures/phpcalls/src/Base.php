<?php

namespace Shop;

class Base
{
    public function __construct(protected string $name = 'base')
    {
    }

    public function hello(): string
    {
        return 'hello ' . $this->name;
    }

    public static function boot(): void
    {
    }
}
