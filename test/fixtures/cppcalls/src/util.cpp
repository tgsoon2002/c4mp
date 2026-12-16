#include "shop/util.h"

namespace shop {
namespace util {

static int roundTo(int v, int step) { return v - v % step; }

int clamp(int v, int hi) {
    return v > hi ? hi : roundTo(v, 1);
}

int format(int v) { return clamp(v, 100); }

std::string format(double v) { return std::to_string(v); }

}  // namespace util

int twiceGlobal(int v) { return util::twice(v); }

}  // namespace shop
