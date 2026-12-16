package com.acme.shop.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

class Audit {
    private static final Logger LOG = LoggerFactory.getLogger(Audit.class);

    static void record(String event) {
        LOG.info("audit: {}", event);
    }
}
