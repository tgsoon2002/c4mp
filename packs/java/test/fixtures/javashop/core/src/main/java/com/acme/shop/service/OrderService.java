package com.acme.shop.service;

import static com.acme.shop.util.Checks.requirePositive;

import com.acme.shop.model.*;
import com.acme.shop.repo.InMemoryRepository;
import com.acme.shop.repo.Repository;
import com.acme.shop.util.Strings;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

public class OrderService {

    public static final int LIMIT = 50;

    private final Repository<String, Order> orders = new InMemoryRepository<>();
    private final List<Listener> listeners = new ArrayList<>();

    public OrderService() {
        this(LIMIT);
    }

    public OrderService(int limit) {
        requirePositive(limit);
    }

    public Order place(String id, Item<String> item, int quantity) {
        requirePositive(quantity);
        Order order = new Order(id, item, quantity);
        orders.save(id, order);
        Audit.record("placed " + id);
        fire(order);
        return order;
    }

    public Optional<Order> find(String id) {
        return orders.find(id);
    }

    public Money total() {
        Money sum = Money.ZERO;
        for (Order o : orders.findAll()) {
            sum = sum.plus(o.total());
        }
        return sum;
    }

    public String describe(Order order) {
        return Strings.pad(order.id()) + order.status().label();
    }

    public void onChange(Listener listener) {
        listeners.add(listener);
    }

    private void fire(Order order) {
        listeners.forEach(l -> l.changed(order));
        new Listener() {
            @Override
            public void changed(Order o) {
                Audit.record("anonymous " + o.id());
            }
        }.changed(order);
    }

    public void cancel(String id) {
        throw new UnsupportedOperationException();
    }

    public void refund(String id) {
        throw new UnsupportedOperationException("TODO: refunds");
    }

    public interface Listener {
        void changed(Order order);
    }

    public static class Order {
        private final String id;
        private final Item<String> item;
        private final int quantity;
        private Status status = Status.NEW;

        public Order(String id, Item<String> item, int quantity) {
            this.id = id;
            this.item = item;
            this.quantity = quantity;
        }

        public String id() {
            return id;
        }

        public Status status() {
            return status;
        }

        public Money total() {
            return item.total(quantity);
        }

        public void pay() {
            if (status.isFinal()) {
                throw new IllegalStateException("final");
            }
            status = Status.PAID;
        }
    }
}
