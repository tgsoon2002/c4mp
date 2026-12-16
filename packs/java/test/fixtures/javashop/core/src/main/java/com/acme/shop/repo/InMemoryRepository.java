package com.acme.shop.repo;

import com.google.common.collect.ImmutableList;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

public class InMemoryRepository<K, V> implements Repository<K, V> {

    private final Map<K, V> data = new HashMap<>();

    @Override
    public Optional<V> find(K key) {
        return Optional.ofNullable(data.get(key));
    }

    @Override
    public List<V> findAll() {
        return ImmutableList.copyOf(data.values());
    }

    @Override
    public void save(K key, V value) {
        data.put(key, value);
    }

    public void visitAll(Visitor<V> visitor) {
        for (V v : data.values()) {
            visitor.visit(v);
        }
    }
}
