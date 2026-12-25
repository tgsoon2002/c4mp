#ifndef MIXED_LIB_H
#define MIXED_LIB_H

#ifdef __cplusplus
extern "C" {
#endif

static inline int twice(int x) {
    return x * 2;
}

int lib_open(int mode);

#ifdef __cplusplus
}
#endif

#endif
