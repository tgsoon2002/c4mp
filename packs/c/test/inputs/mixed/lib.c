#include "lib.h"

int lib_open(int mode) {
    return twice(mode) + 1;
}
