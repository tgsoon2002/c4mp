#include "platform_unix.c"

static int platform_ready = 0;

int platform_init(void) {
    platform_ready = unix_setup();
    return platform_ready;
}
