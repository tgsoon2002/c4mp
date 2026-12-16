#include "shop/money.h"
#include <cstdio>

namespace shop {

Money::Money(long cents) : c_(cents) {}

long Money::cents() const { return c_; }

Money Money::plus(const Money& other) const {
    printf("%ld\n", c_);
    return Money(cents() + other.cents());
}

Money Money::zero() { return Money(0); }

}  // namespace shop
