package com.acme.shop.app;

import static org.testng.Assert.assertNotNull;

import org.testng.annotations.Test;

@Test
public class GreeterTest {

    @Test(groups = "smoke")
    public void helloDoesNotThrow() {
        Greeter.hello("world");
        assertNotNull(new Greeter[0]);
    }
}
