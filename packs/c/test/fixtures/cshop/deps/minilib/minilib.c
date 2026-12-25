#include "minilib.h"

static long state;

long money_make(long a, long b) {
    state = a * b;
    return state;
}

void minilib_reset(void) {
    state = 0;
}
