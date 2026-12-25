#include <stdio.h>
#include "ledger.h"

int new = 1, class = 2;

static void report(const struct ledger *l) {
    money_t total = ledger_total(l);
    printf("%ld cents in %zu entries\n", money_cents(total), l->count);
}

int main(int argc, char **argv) {
    struct ledger *l = ledger_open();
    ledger_post(l, new, money_make(250, "EUR"));
    ledger_post(l, class, money_make(1999, "EUR"));
    report(l);
    ledger_close(l);
    return argc > 1 ? 1 : 0;
}
