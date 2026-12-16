package orders

import (
	"context"
	"testing"

	"example.com/goshop/internal/store"
)

func TestNames(t *testing.T) {
	items := store.NewMemory()
	got := Names(context.Background(), items, Order{})
	if len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}

func TestServiceTotal(t *testing.T) {
	svc := NewService(store.NewMemory())
	svc.Total(context.Background(), Order{})
}
