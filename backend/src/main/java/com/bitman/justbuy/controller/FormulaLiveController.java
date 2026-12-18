package com.bitman.justbuy.controller;

import com.bitman.justbuy.service.FormulaLiveMonitor;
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
}
