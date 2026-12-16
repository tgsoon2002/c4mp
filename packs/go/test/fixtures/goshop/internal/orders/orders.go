package orders

import (
	"context"
	"fmt"
	str "strings"

	"example.com/audit"
	"example.com/goshop/internal/store"
	"example.com/goshop/internal/util"
	"example.com/goshop/pkg/money"
	"github.com/acme/ext"
	_ "embed"
)

// Line is one line of an order.
type Line struct {
	ItemID string
	Qty    int
}

// Order groups lines for one customer.
type Order struct {
	ID    string
	Lines []Line
	store.Store
}

// Service places orders.
type Service struct {
	items store.Store
	log   func(string)
}

// NewService wires the service.
func NewService(items store.Store) *Service {
	s := &Service{items: items}
	s.log = func(m string) { fmt.Println(audit.Log(audit.Entry{Actor: "svc", Action: m})) }
	return s
}

// Total adds up an order.
func (s *Service) Total(ctx context.Context, o Order) (money.Cents, error) {
	sum := money.Zero
	for _, l := range o.Lines {
		it, ok := s.items.Get(ctx, l.ItemID)
		if !ok {
			return 0, fmt.Errorf("unknown item %q", l.ItemID)
		}
		sum = sum.Add(it.Price * money.Cents(l.Qty))
	}
	s.note("total")
	return sum, nil
}

func (s *Service) note(m string) {
	s.log(str.ToUpper(m))
	go s.audit(m)
	defer s.flush()
}

func (s *Service) audit(m string) { _ = ext.Version() }

func (s *Service) flush() {}

// Names lists the item names of an order.
func Names(ctx context.Context, items store.Store, o Order) []string {
	ids := util.Map(o.Lines, func(l Line) string { return l.ItemID })
	return util.Map[string, string](ids, func(id string) string {
		it, _ := items.Get(ctx, id)
		return it.Name
	})
}

// Unfinished is not written yet.
func Unfinished() { panic("TODO: later") }
