package com.agentops.auth;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import io.jsonwebtoken.JwtException;

class JwtTokenServiceTest {

    private final JwtTokenService jwt = new JwtTokenService(
            "agentops-test-secret-must-be-at-least-32-bytes-long", 60_000L);

    @Test
    void issueAndParse() {
        String token = jwt.issue("demo", "admin");
        assertEquals("demo", jwt.username(token));
        assertEquals("admin", jwt.role(token));
    }

    @Test
    void rejectsTamperedToken() {
        String token = jwt.issue("demo", "agent") + "tampered";
        assertThrows(JwtException.class, () -> jwt.username(token));
    }

    @Test
    void rejectsShortSecret() {
        assertThrows(IllegalArgumentException.class,
                () -> new JwtTokenService("too-short", 60_000L));
    }

    @Test
    void apiKeyFormatAndHash() {
        assertTrue(ApiKeyService.validFormat("ak_0123456789abcdef"));
        assertFalse(ApiKeyService.validFormat("sk_0123456789abcdef"));
        String hash = ApiKeyService.sha256("ak_0123456789abcdef");
        assertEquals(64, hash.length());
        assertTrue(hash.matches("[0-9a-f]{64}"));
    }
}
