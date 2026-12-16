// Package money holds amounts in cents.
package money

import (
	"errors"
	"fmt"
)

// Cents is an amount in the smallest unit.
type Cents int64

// Currency is a three-letter code.
type Currency = string

const (
	// USD is the default currency.
	USD Currency = "USD"
	EUR Currency = "EUR"
)

// ErrNegative is returned for amounts below zero.
var ErrNegative = errors.New("negative amount")

// Zero is the empty amount.
var Zero Cents

// New checks and wraps an amount.
func New(c int64) (Cents, error) {
	if c < 0 {
		return 0, ErrNegative
	}
	return Cents(c), nil
}

// String formats the amount with two decimals.
func (c Cents) String() string {
	return fmt.Sprintf("%d.%02d", c/100, c%100)
}

// Add returns the sum.
func (c Cents) Add(o Cents) Cents { return c + o }
