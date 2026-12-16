package com.acme.shop.app;

final class Greeter {
    private Greeter() {
    }

    static void hello(String who) {
        System.out.println("hello " + who);
    }
}
