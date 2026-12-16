#define FMT_EXPORT
#define NLOHMANN_JSON_NAMESPACE_BEGIN namespace nlohmann {
#define NLOHMANN_JSON_NAMESPACE_END }
NLOHMANN_JSON_NAMESPACE_BEGIN
class Json { public: void ser() {} };
NLOHMANN_JSON_NAMESPACE_END
FMT_EXPORT class Formatter { public: int format(int a); };
FMT_BEGIN_NAMESPACE
void other() {}
FMT_END_NAMESPACE
#define X(n) void fn_##n() {}
X(a) X(b)
