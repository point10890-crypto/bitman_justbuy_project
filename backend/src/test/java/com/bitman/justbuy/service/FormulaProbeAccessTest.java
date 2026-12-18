package com.bitman.justbuy.service;

import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;

class FormulaProbeAccessTest {
    @Test
    void oneActiveHandleExpiresAt150SecondsAndCanBeRevoked() {
        var time = new AtomicLong();
        var access = new FormulaProbeAccess(time::get);
        assertThat(access.accepts(null)).isFalse();
        var first = access.issue();
        assertThat(first).matches("fp1_[a-zA-Z0-9_-]{43}");
        assertThat(access.accepts(first)).isTrue();
        var second = access.issue();
        assertThat(access.accepts(first)).isFalse();
        assertThat(access.accepts(second + "x")).isFalse();
        time.set(Duration.ofSeconds(150).toNanos() - 1);
        assertThat(access.accepts(second)).isTrue();
        time.incrementAndGet();
        assertThat(access.accepts(second)).isFalse();
        var third = access.issue();
        assertThat(new FormulaProbeAccess().accepts(third)).isFalse();
        access.revoke();
        assertThat(access.accepts(third)).isFalse();
    }
}
