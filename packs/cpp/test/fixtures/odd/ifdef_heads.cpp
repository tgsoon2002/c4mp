// b1107: #ifdef/#else giving one body two heads (function, struct, nested #if inside a kept branch).
void before() {}
#ifdef WIN32
void f(int a) {
#else
void f(long a) {
#endif
  (void)a;
}
#if defined(A)
struct S : Base {
#elif defined(B)
struct S : Other {
#else
struct S {
#endif
  int x;
#ifdef DEBUG
  void dump() {}
#endif
};
#ifdef WIN32
void win() {}
#else
void posix() {}
#endif
void after() {}
