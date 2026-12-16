package com.acme.shop.model;

import com.acme.shop.util.Checks;

import java.util.ArrayList;
import java.util.List;

@SuppressWarnings("unused")
public class Item<T extends Comparable<T>> implements Priced {

    private final String name;
    private final Money price;
    private final List<T> tags = new ArrayList<>();

    private Item(Builder builder) {
        this.name = builder.name;
        this.price = builder.price;
    }

    public static Builder builder() {
        return new Builder();
    }

    @Override
    public Money price() {
        return price;
    }

    public String name() {
        return name;
    }

    public <R> List<R> mapTags(java.util.function.Function<T, R> f) {
        List<R> out = new ArrayList<>();
        tags.forEach(t -> out.add(f.apply(t)));
        return out;
    }

    public void addTag(T tag) {
        Checks.notNull(tag, "tag");
        tags.add(tag);
    }

    public void export() {
        throw new UnsupportedOperationException("export is not implemented yet");
    }

    public void archive() {
        // nothing to do
    }

    public static class Builder {
        private String name;
        private Money price = Money.ZERO;

        public Builder name(String name) {
            this.name = Checks.notNull(name, "name");
            return this;
        }

        public Builder price(Money price) {
            this.price = price;
            return this;
        }

        public Item<String> build() {
            return new Item<>(this);
        }
    }
}
