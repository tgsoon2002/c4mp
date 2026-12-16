<?php

namespace Shop\Models;

class Order
{
    public function __construct(private int $id, private float $total)
    {
    }

    public function total(): float
    {
        return $this->total;
    }

    public function pay(float $amount): bool
    {
        return $amount >= $this->total();
    }

    public static function free(): self
    {
        return new self(0, 0.0);
    }

    public function copy(): static
    {
        return new static($this->id, $this->total);
    }

    public function __invoke(int $n): int
    {
        return $n;
    }
}

function make_order(int $id, float $total): Order
{
    return new Order($id, $total);
}
