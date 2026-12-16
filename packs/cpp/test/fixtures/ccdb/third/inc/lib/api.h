#pragma once
namespace lib {
inline int answer() { return 42; }
class Api {
 public:
  int version() const { return 1; }
};
}
