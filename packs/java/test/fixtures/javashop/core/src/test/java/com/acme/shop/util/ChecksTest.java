package com.acme.shop.util;

import static org.junit.Assert.assertEquals;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.junit.runners.JUnit4;

@RunWith(JUnit4.class)
public class ChecksTest {

    @Test
    public void positiveStaysPositive() {
        assertEquals(3, Checks.requirePositive(3));
    }

    @Test(expected = IllegalArgumentException.class)
    public void zeroIsRejected() {
        Checks.requirePositive(0, "n");
    }

    @Test(expected = IllegalArgumentException.class)
    public void nullIsRejected() {
        Checks.notNull(null, "x");
    }
}
