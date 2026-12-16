#include <type_traits>
template <typename T, typename... Rest> struct Box { T v; T get() const { return v; } };
template <typename... Ts> auto sum(Ts... ts) -> decltype((ts + ...)) { return (ts + ...); }
template <typename T, typename = std::enable_if_t<std::is_integral_v<T>>> T enable(T t) { return t; }
template <> struct Box<int> { int get() { return 0; } };
template <class T> concept C = requires(T t) { t.x; };
constexpr auto trailing(int a) -> int { return a; }
struct Spec { template <int N> void run() {} };
