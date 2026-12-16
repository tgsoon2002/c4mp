package com.acme.shop.tools;

import static org.junit.jupiter.api.Assertions.assertNotNull;

import org.junit.jupiter.api.Test;

class ReportIT {
    @Test
    void reportClassLoads() {
        assertNotNull(new Report());
    }
}
