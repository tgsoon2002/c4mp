class Cls {
public:
#ifdef WIN32
  void run(int a) {
#else
  void run(long a) {
#endif
    (void)a;
  }
};
void tail() {}
