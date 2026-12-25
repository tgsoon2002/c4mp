#include <stdlib.h>
#include "ledger.h"
#include "minilib.h"

int ledger_version = 2;

static struct entry *entry_new(int id, money_t amount) {
    struct entry *e = malloc(sizeof(*e));
    e->id = id;
    e->amount = amount;
    e->next = NULL;
    return e;
}

struct ledger *ledger_open(void) {
    struct ledger *l = calloc(1, sizeof(*l));
    return l;
}

void ledger_post(struct ledger *l, int id, money_t amount) {
    struct entry *e = entry_new(id, amount);
    if (l->tail) l->tail->next = e; else l->head = e;
    l->tail = e;
    l->count++;
}

money_t ledger_total(const struct ledger *l) {
    money_t total = money_make(0, "EUR");
    for (struct entry *e = l->head; e; e = e->next) total = money_add(total, e->amount);
    return total;
}

void ledger_close(struct ledger *l) {
    struct entry *e = l->head;
    while (e) {
        struct entry *next = e->next;
        free(e);
        e = next;
    }
    free(l);
    minilib_reset();
}
