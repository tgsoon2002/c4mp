package com.acme.shop.app;

import com.acme.shop.model.Item;
import com.acme.shop.model.Money;
import com.acme.shop.service.*;
import com.acme.shop.util.Strings;

import java.util.Scanner;

public class Main {

    public static void main(String[] args) {
        OrderService service = new OrderService(10);
        Item<String> item = Item.builder().name("lamp").price(Money.of("12.00", "EUR")).build();
        OrderService.Order order = service.place("o1", item, 1);
        order.pay();
        System.out.println(Strings.title(service.describe(order)));
        try (Scanner in = new Scanner(System.in)) {
            while (in.hasNextLine()) {
                String line = in.nextLine();
                if (line.isBlank()) {
                    break;
                }
                service.cancel(line);
            }
        }
        Greeter.hello(service.total().toString());
    }
}
