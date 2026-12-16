package com.acme.shop.model;

import java.math.BigDecimal;
import java.util.Objects;

/**
 * An amount in one currency.
 */
public record Money(BigDecimal amount, String currency) implements Comparable<Money> {

    public static final Money ZERO = new Money(BigDecimal.ZERO, "EUR");

    public Money {
        Objects.requireNonNull(amount, "amount");
    }

    public static Money of(String amount, String currency) {
        return new Money(new BigDecimal(amount), currency);
    }

    public Money plus(Money other) {
        return new Money(amount.add(other.amount), currency);
    }

    public Money times(int factor) {
        return new Money(amount.multiply(BigDecimal.valueOf(factor)), currency);
    }

    @Override
    public int compareTo(Money other) {
        return amount.compareTo(other.amount);
    }
}
