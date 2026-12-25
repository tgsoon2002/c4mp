# A tiny shop in C: the fixture of the C pack tests (hand-made, generic).
CC ?= cc
CFLAGS += -Wall -Iinclude

OBJS = src/money.o src/ledger.o src/main.o src/platform.o

shop: $(OBJS)
	$(CC) -o $@ $(OBJS)

clean:
	rm -f shop $(OBJS)
