package com.acme.shop.util;

public final class Checks {

    private Checks() {
    }

    public static <T> T notNull(T value, String what) {
        if (value == null) {
            throw new IllegalArgumentException(what + " must not be null");
        }
        return value;
    }

    public static int requirePositive(int n) {
        return requirePositive(n, "value");
    }

    public static int requirePositive(int n, String what) {
        if (n <= 0) {
            throw new IllegalArgumentException(what + " must be positive: " + n);
        }
        return n;
    }
}
