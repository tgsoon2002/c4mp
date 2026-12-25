#ifndef SHOP_MONEY_H
#define SHOP_MONEY_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct money {
    long cents;
    char currency[4];
} money_t;

typedef struct {
    int numerator;
    int denominator;
} ratio_t;

enum rounding {
    ROUND_DOWN,
    ROUND_UP,
};

union cell {
    long whole;
    double fraction;
};

#define MONEY_ZERO { 0, "EUR" }
#define money_is_zero(m) ((m).cents == 0)

money_t money_make(long cents, const char *currency);
money_t money_add(money_t a, money_t b);
long money_round(money_t m, enum rounding mode);
int money_compare(const void *a, const void *b);

static inline long money_cents(money_t m) {
    return m.cents;
}

#ifdef __cplusplus
}
#endif

#endif
