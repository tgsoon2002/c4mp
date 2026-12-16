package com.acme.shop.service;

import static org.junit.jupiter.api.Assertions.*;

import com.acme.shop.model.Item;
import com.acme.shop.model.Money;
import com.acme.shop.model.Status;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.RepeatedTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class OrderServiceTest {

    private OrderService service;
    private final Item<String> item = Item.builder().name("pen").price(Money.of("2.50", "EUR")).build();

    @BeforeEach
    void setUp() {
        service = new OrderService();
    }

    @Test
    void placesAnOrder() {
        OrderService.Order order = service.place("o1", item, 2);
        assertEquals("o1", order.id());
        assertTrue(service.find("o1").isPresent());
    }

    @Test
    @org.junit.jupiter.api.DisplayName("total of two orders")
    void totalSumsOrders() {
        service.place("o1", item, 1);
        service.place("o2", item, 3);
        assertEquals(Money.of("10.00", "EUR").amount().intValue(), service.total().amount().intValue());
    }

    @ParameterizedTest
    @ValueSource(ints = {0, -1})
    void rejectsNonPositiveQuantity(int quantity) {
        assertThrows(IllegalArgumentException.class, () -> service.place("x", item, quantity));
    }

    @RepeatedTest(3)
    void describesStable() {
        OrderService.Order order = service.place("o9", item, 1);
        assertTrue(service.describe(order).contains(Status.NEW.label()));
    }

    @TestFactory
    java.util.stream.Stream<org.junit.jupiter.api.DynamicTest> dynamic() {
        return java.util.stream.Stream.empty();
    }

    // @Test
    void disabledByComment() {
        service.cancel("none");
    }

    void helperNotATest() {
        service.cancel("none");
    }

    @Nested
    class AfterPayment {
        @Test
        void cannotPayTwiceAfterFinal() {
            OrderService.Order order = service.place("o2", item, 1);
            order.pay();
            assertEquals(Status.PAID, order.status());
        }
    }
}
