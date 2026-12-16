package com.acme.shop.model;

public enum Status {
    NEW("n"),
    PAID("p") {
        @Override
        public boolean isFinal() {
            return false;
        }
    },
    SHIPPED("s"),
    CANCELLED("c");

    private static final String PREFIX = "status-";

    private final String code;

    Status(String code) {
        this.code = code;
    }

    public boolean isFinal() {
        return this == SHIPPED || this == CANCELLED;
    }

    public String label() {
        return PREFIX + code;
    }
}
