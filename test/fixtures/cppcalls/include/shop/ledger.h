#pragma once
#include <vector>
#include "shop/money.h"

namespace shop {

class Ledger : public Auditable {
public:
    void post(const Money& m);
    Money total() const;
    int speak() const override;
    void flush() { post(sum_); resetCount(); }
    long peek() const { return last_->cents() + sum_.cents(); }

private:
    void resetCount();
    Money sum_{0};
    Money* last_ = nullptr;
    std::vector<Money> items_;
    int count_ = 0;
};

// Both of these are defined here: the first element of the name is the one a call reaches.
inline int stamp(int v) { return v; }

}  // namespace shop
