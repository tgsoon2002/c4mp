class Outer {
public:
  class Inner { public: struct Deep { void run() {} }; };
  template <class T> class Member { void m() {} };
  friend int operator+(const Outer&, const Outer&) { return 0; }
  Outer& operator=(const Outer&) = default;
};
long double operator"" _lit(long double x) { return x; }
int main() { auto l = [](int a) { return a; }; return l(1); }
