#include "shop/ledger.h"
#include <algorithm>

#define LOG(x) (void)(x)

namespace shop {

static int bump(int v) { return v + 1; }

void Ledger::post(const Money& m) {
    items_.push_back(m);
    sum_ = sum_.plus(m);
    last_ = &items_.back();
    count_ = bump(count_);
    LOG(util::clamp(count_, 10));
}

Money Ledger::total() const {
    Money acc(0);
    Money init{5};
    acc = acc.plus(init);
    Money* p = &acc;
    long a = p->cents();
    long b = this->peek();
    auto* q = new Money(7);
    long c = q->cents();
    delete q;
    auto r = Money::zero();
    long d = r.cents() + a + b + c;
    return Money(d);
}

int Ledger::speak() const { return audit() + Auditable::speak(); }

void Ledger::resetCount() { count_ = stamp(0); }

}  // namespace shop
