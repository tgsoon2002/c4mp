package com.acme.shop.model;

public interface Priced {

    int MAX_QUANTITY = 1000;

    Money price();

    default Money total(int quantity) {
        return price().times(quantity);
    }

    static Money sum(Priced... items) {
        Money sum = Money.ZERO;
        for (Priced item : items) {
            sum = sum.plus(item.price());
        }
        return sum;
    }
}
