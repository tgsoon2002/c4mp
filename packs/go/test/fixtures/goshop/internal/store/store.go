package store

import (
	"context"
	"sync"

	"example.com/goshop/internal/util"
	"example.com/goshop/pkg/money"
)

// Item is a thing the shop sells.
type Item struct {
	ID    string
	Name  string
	Price money.Cents
}

// Store keeps items.
type Store interface {
	Get(ctx context.Context, id string) (Item, bool)
	Put(ctx context.Context, it Item) error
	fmtStringer
}

type fmtStringer interface{ String() string }

// Memory is the in-memory Store.
type Memory struct {
	mu    sync.Mutex
	items map[string]Item
}

// NewMemory makes an empty store.
func NewMemory() *Memory {
	return &Memory{items: map[string]Item{}}
}

// Get returns an item.
func (m *Memory) Get(ctx context.Context, id string) (Item, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	it, ok := m.items[id]
	return it, ok
}

// Put stores an item.
func (m *Memory) Put(ctx context.Context, it Item) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.items[it.ID] = it
	return m.validate(it)
}

func (m *Memory) validate(it Item) error {
	if it.ID == "" {
		panic("not implemented")
	}
	return nil
}

// IDs lists the ids.
func (m *Memory) IDs() []string {
	return util.Keys(m.items)
}

func (m *Memory) String() string { return "memory" }

func (*Memory) noop() {}

func init() {
	_ = NewMemory()
}

func init() {}
