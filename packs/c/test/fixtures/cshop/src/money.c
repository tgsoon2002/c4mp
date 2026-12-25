#include <stdio.h>
#include <string.h>
#include "shop/money.h"
#include "nothing.h"

#define NO_SANITIZE(x) __attribute__((no_sanitize(x)))

typedef struct hooks {
    void (*on_add)(struct hooks *h, long cents);
    int calls;
} hooks_t;

static hooks_t hooks;

static long clamp(long v) {
    return v < 0 ? 0 : v;
}

money_t money_make(long cents, const char *currency) {
    money_t m;
    m.cents = clamp(cents);
    strncpy(m.currency, currency, 3);
    m.currency[3] = '\0';
    return m;
}

money_t money_add(money_t a, money_t b) {
    money_t sum = money_make(a.cents + b.cents, a.currency);
    if (hooks.on_add) hooks.on_add(&hooks, sum.cents);
    return sum;
}

long money_round(m, mode)
    money_t m;
    enum rounding mode;
{
    long units = m.cents / 100;
    return mode == ROUND_UP && m.cents % 100 ? units + 1 : units;
}

static void NO_SANITIZE("bounds") money_dump(const money_t *m) {
    printf("%ld %s\n", m->cents, m->currency);
}

int money_compare(const void *a, const void *b) {
    const money_t *x = a;
    const money_t *y = b;
    money_dump(x);
    return (x->cents > y->cents) - (x->cents < y->cents);
}
