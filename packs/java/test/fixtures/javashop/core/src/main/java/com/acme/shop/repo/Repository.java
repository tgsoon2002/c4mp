package com.acme.shop.repo;

import java.util.List;
import java.util.Optional;

public interface Repository<K, V> {
    Optional<V> find(K key);

    List<V> findAll();

    void save(K key, V value);

    @FunctionalInterface
    interface Visitor<V> {
        void visit(V value);
    }
}
