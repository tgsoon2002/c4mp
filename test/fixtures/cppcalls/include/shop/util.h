#pragma once
#include <string>

namespace shop {
namespace util {

int clamp(int v, int hi);            // defined in src/util.cpp
int format(int v);                   // two overloads, defined in src/util.cpp
std::string format(double v);
int declaredOnly(int v);             // defined in src/elsewhere.cpp: another stem than the header
inline int twice(int v) { return v * 2; }

template <typename T>
T maxOf(T a, T b) {
    return a > b ? a : b;
}

namespace detail {
inline int hidden(int v) { return twice(v) + 1; }
}  // namespace detail

}  // namespace util

int twiceGlobal(int v);              // shop::twiceGlobal, defined in src/util.cpp

}  // namespace shop
