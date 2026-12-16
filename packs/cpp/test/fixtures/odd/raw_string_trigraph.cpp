const char* a() { return R"x(} void fake() { /* )x"; }
void b() { int v[2] <: 1, 2 :>; }
