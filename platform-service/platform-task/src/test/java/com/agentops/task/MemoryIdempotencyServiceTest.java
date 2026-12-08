package com.agentops.task;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Duration;

import org.junit.jupiter.api.Test;

class MemoryIdempotencyServiceTest {

    private final IdempotencyService svc = new MemoryIdempotencyService();

    @Test
    void claimsOnceThenRejects() {
        assertTrue(svc.claim("msg-1", Duration.ofSeconds(30)));
        assertFalse(svc.claim("msg-1", Duration.ofSeconds(30)));
    }

    @Test
    void differentKeysIndependent() {
        assertTrue(svc.claim("a", Duration.ofSeconds(30)));
        assertTrue(svc.claim("b", Duration.ofSeconds(30)));
    }

    @Test
    void expiredClaimCanBeReclaimed() throws InterruptedException {
        assertTrue(svc.claim("short", Duration.ofMillis(10)));
        Thread.sleep(30);
        assertTrue(svc.claim("short", Duration.ofMillis(100)));
    }
}
