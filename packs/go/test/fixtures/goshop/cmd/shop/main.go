package main

import (
	"context"
	"fmt"
	"os"

	"example.com/goshop/internal/orders"
	"example.com/goshop/internal/store"
	"golang.org/x/text/language"
)

func main() {
	items := store.NewMemory()
	svc := orders.NewService(items)
	total, err := svc.Total(context.Background(), orders.Order{ID: "1"})
	if err != nil {
		fmt.Fprintln(os.Stderr, err, language.English)
		os.Exit(1)
	}
	fmt.Println(total)
}
