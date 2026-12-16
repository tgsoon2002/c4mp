<?php

namespace Shop\Services;

use Psr\Log\LoggerInterface;
use Shop\Base;
use Shop\Facades\Cache;
use Shop\Models\Order as Ord;
use Shop\Models\{Order};
use Shop\Util as U;
use Symfony\Component\Yaml\Yaml;
use function Shop\Models\make_order;
use function Shop\Util\fmt as format;

class Billing extends Base
{
    private Tax $tax;
    private ?Order $current = null;
    private $untyped;

    public function __construct(private LoggerInterface $logger, Tax $tax)
    {
        parent::__construct('billing');
        $this->tax = $tax;
        $this->logger->info('x');
    }

    public function charge(Order $o, $loose, Order|Tax $either): bool
    {
        $a = new Order(1, 2.0);
        $b = make_order(2, 3.0);
        $c = Ord::free();
        $d = $this->build();
        $e = $loose->get();
        $a->total();
        $b->pay(1.0);
        $c->total();
        $d->total();
        $e->total();
        $o->pay(1.0);
        $loose->pay(1.0);
        $either->rate();
        $this->current->total();
        $this->tax->rate();
        $this->untyped->go();
        $this->helper();
        self::boot();
        static::stat();
        $this->hello();
        parent::boot();
        Tax::vat(1.0);
        \Shop\Models\Order::free();
        U\fmt(1.0);
        format(2.0);
        \Shop\Util\fmt(3.0);
        money(1.0);
        slug('A');
        missing_function();
        strlen('abc');
        \strtoupper('x');
        Cache::get('k');
        Yaml::parse('x');
        (new Order(3, 4.0))->pay(2.0);
        $this->build()->total();
        $o(5);
        $loose(6);
        $loose->$o();
        call_user_func([$o, 'pay'], 1.0);
        $fn = fn (Order $x) => $x->total();
        $cb = function () use ($o) { return $o->total() + $this->helper(); };
        $anon = new class { public function go() { return $this->helper(); } };
        $name = 'pay';
        $o->$name(1.0);
        isset($o);
        foreach ($this->all() as $item) {
            $item->total();
        }
        return true;
    }

    private function build(): Order
    {
        return new Order(0, 0.0);
    }

    private function helper(): int
    {
        return 1;
    }

    public static function stat(): void
    {
    }

    private function all(): array
    {
        return [];
    }
}

if (!function_exists('billing_boot')) {
    function billing_boot()
    {
        return new Billing(new \Psr\Log\NullLogger(), new Tax());
    }
}

billing_boot();
