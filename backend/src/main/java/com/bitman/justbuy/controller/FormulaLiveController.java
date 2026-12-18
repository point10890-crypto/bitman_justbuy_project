package com.bitman.justbuy.controller;

import com.bitman.justbuy.service.FormulaLiveMonitor;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
public class FormulaLiveController {
    private final SubscriptionAccessGuard guard;
    private final FormulaLiveMonitor monitor;

    public FormulaLiveController(SubscriptionAccessGuard guard, FormulaLiveMonitor monitor) {
        this.guard = guard;
        this.monitor = monitor;
    }

    @GetMapping("/api/analysis/formula-agent/live")
    public FormulaLiveMonitor.Status status(@AuthenticationPrincipal UUID userId) {
        guard.requirePro(userId);
        return monitor.status();
    }

    @GetMapping("/api/analysis/formula-agent/eight-signal")
    public FormulaLiveMonitor.Status eightSignal(@AuthenticationPrincipal UUID userId) {
        var snapshot = status(userId);
        if (!(snapshot.result() instanceof ObjectNode result)) return snapshot;
        var selected = result.deepCopy();
        selected.remove("riemann");
        return new FormulaLiveMonitor.Status(snapshot.status(), snapshot.universe(), snapshot.running(), selected);
    }

    @GetMapping("/api/analysis/formula-agent/riemann")
    public FormulaLiveMonitor.Status riemann(@AuthenticationPrincipal UUID userId) {
        var snapshot = status(userId);
        JsonNode result = snapshot.result();
        if (result == null || !result.path("riemann").isObject()) {
            String state = result == null ? snapshot.status() : "CLOSED".equals(snapshot.status()) ? "CLOSED" : "WAITING";
            return new FormulaLiveMonitor.Status(state, snapshot.universe(), snapshot.running(), null);
        }
        var strategy = ((ObjectNode) result.path("riemann")).deepCopy();
        for (String field : new String[]{"day", "market", "environment", "snapshot_time", "oldest_observed_at", "attempted"}) {
            if (result.has(field)) strategy.set(field, result.get(field));
        }
        String state = "CLOSED".equals(snapshot.status()) ? "CLOSED"
            : strategy.path("checked").asInt() == snapshot.universe() && strategy.path("missing").asInt() == 0
                ? "READY" : "PARTIAL";
        return new FormulaLiveMonitor.Status(state, snapshot.universe(), snapshot.running(), strategy);
    }
}
