// LP-8d (b1064) parity input: include dirs from compile_commands.json (no CMake, no src/ include/ defaults).
#include "lib/api.h"
#include <lib/api.h>
#include "conf.h"
#include <sys/posix.h>
#include "util.h"
#include "nowhere/lost.h"
#include <vector>

int main() { return lib::answer() + util::twice(conf::kBase); }
