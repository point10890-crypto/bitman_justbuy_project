package com.bitman.justbuy.controller;

import com.bitman.justbuy.service.FormulaLiveMonitor;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class FormulaLiveControllerTest {
    @Test
    void servesOnlyTheSelectedStrategyAndKeepsLegacyResponse() throws Exception {
        var guard = mock(SubscriptionAccessGuard.class);
        var monitor = mock(FormulaLiveMonitor.class);
        var user = UUID.randomUUID();
        var payload = new ObjectMapper().readTree("""
            {"input_count":421,"rows":[],"riemann":{"checked":420,"missing":1,"rows":[]}}
            """);
        when(monitor.status()).thenReturn(new FormulaLiveMonitor.Status("READY", 421, false, payload));
        var controller = new FormulaLiveController(guard, monitor);

        assertThat(controller.eightSignal(user).result().has("riemann")).isFalse();
        var riemann = controller.riemann(user);
        assertThat(riemann.status()).isEqualTo("PARTIAL");
        assertThat(riemann.result().path("checked").asInt()).isEqualTo(420);
        assertThat(riemann.result().has("input_count")).isFalse();
        assertThat(controller.status(user).result().has("riemann")).isTrue();
        verify(guard, times(3)).requirePro(user);
    }
}
