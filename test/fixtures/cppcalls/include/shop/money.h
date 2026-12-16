#pragma once
#include "shop/util.h"

namespace shop {

class Money {
public:
    explicit Money(long cents);
    long cents() const;
    Money plus(const Money& other) const;
    static Money zero();
    bool isZero() const { return cents() == 0; }
    long doubled() const { return util::twice(static_cast<int>(c_)); }

private:
    long c_;
};

class Auditable {
public:
    virtual ~Auditable() {}
    virtual int speak() const { return 1; }
    int audit() const { return speak(); }
};

}  // namespace shop
