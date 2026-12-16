package store_test

import (
	"context"
	"testing"

	"example.com/goshop/internal/store"
)

func TestMemoryPutGet(t *testing.T) {
	s := store.NewMemory()
	ctx := context.Background()
	if err := s.Put(ctx, store.Item{ID: "a"}); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.Get(ctx, "a"); !ok {
		t.Fatal("missing")
	}
}
