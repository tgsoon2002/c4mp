<?php

namespace Shop\Services;

class Tax
{
    public static function vat(float $amount): float
    {
        return $amount * 0.2;
    }

    public function rate(): float
    {
        return 0.2;
    }
}
