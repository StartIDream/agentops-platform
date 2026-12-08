package com.agentops.common;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

class TraceContextTest {

    @AfterEach
    void clean() {
        TraceContext.clear();
    }

    @Test
    void parsesValidTraceparent() {
        String[] ids = TraceContext.parse("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01");
        assertNotNull(ids);
        assertEquals("4bf92f3577b34da6a3ce929d0e0e4736", ids[0]);
        assertEquals("00f067aa0ba902b7", ids[1]);
    }

    @Test
    void rejectsUnsampledAndMalformed() {
        assertNull(TraceContext.parse("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00"));
        assertNull(TraceContext.parse("garbage"));
        assertNull(TraceContext.parse(null));
    }

    @Test
    void generatesWhenAbsent() {
        String[] ids = TraceContext.ensure(null);
        assertEquals(32, ids[0].length());
        assertEquals(16, ids[1].length());
        assertTrue(ids[0].matches("[0-9a-f]{32}"));
    }

    @Test
    void mdcRoundTrip() {
        TraceContext.set("abc", "def");
        assertEquals("abc", TraceContext.getTraceId());
        TraceContext.clear();
        assertNull(TraceContext.getTraceId());
    }
}
