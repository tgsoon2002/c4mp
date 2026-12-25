#ifndef SHOP_LEDGER_H
#define SHOP_LEDGER_H

#include "shop/money.h"

struct entry {
    int id;
    money_t amount;
    struct entry *next;
};

struct ledger {
    struct entry *head;
    struct entry *tail;
    size_t count;
};

struct ledger *ledger_open(void);
void ledger_post(struct ledger *l, int id, money_t amount);
money_t ledger_total(const struct ledger *l);
void ledger_close(struct ledger *l);

#endif
