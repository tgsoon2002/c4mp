#include <vector>
#include <algorithm>
#include "shop/ledger.h"

using shop::util::clamp;
using namespace shop::util;

namespace shop {

int helper(int v) { return v; }

int main2(Auditable* base, int (*fp)(int)) {
    Ledger ledger;
    ledger.post(Money(3));
    Money m(1);
    std::vector<int> v(3);
    std::sort(v.begin(), v.end());
    int a = util::clamp(5, 3);
    int b = util::format(1);
    int c = util::maxOf<int>(1, 2);
    int d = util::declaredOnly(1);
    int e = util::detail::hidden(2);
    int f = twiceGlobal(2) + ::shop::twiceGlobal(3);
    int g = helper(1) + fp(2) + base->speak();
    auto lam = [&](int x) { return util::twice(x) + helper(x); };
    int h = lam(1);
    int i = m.isZero() + ledger.total().cents();
    Money sum = m + m;
    int j = missing(1) + absl::StrCat(1) + abs(-1);
    return a + b + c + d + e + f + g + h + i + j + (int)sizeof(sum);
}

}  // namespace shop

int main() {
    shop::Money z = shop::Money::zero();
    return shop::main2(nullptr, nullptr) + clamp(1, 2) + twice(3) + (z.isZero() ? 1 : 0);
}
