package com.bitman.justbuy.controller;

import com.bitman.justbuy.dto.SubscriptionApplyRequest;
import com.bitman.justbuy.dto.SubscriptionPlanDto;
import com.bitman.justbuy.dto.UserDto;
import com.bitman.justbuy.entity.SubscriptionEvent;
import com.bitman.justbuy.entity.SubscriptionPlan;
import com.bitman.justbuy.service.SubscriptionService;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.UUID;
import java.util.Arrays;
import java.util.List;

@RestController
@RequestMapping("/api/subscription")
public class SubscriptionController {

    private final SubscriptionService subscriptionService;

    public SubscriptionController(SubscriptionService subscriptionService) {
        this.subscriptionService = subscriptionService;
    }

    @GetMapping("/plans")
    public List<SubscriptionPlanDto> plans() {
        return Arrays.stream(SubscriptionPlan.values()).map(SubscriptionPlanDto::from).toList();
    }

    @GetMapping("/history")
    public ResponseEntity<List<SubscriptionEvent.History>> history(@AuthenticationPrincipal UUID userId) {
        return ResponseEntity.ok().cacheControl(org.springframework.http.CacheControl.noStore())
                .body(subscriptionService.history(userId));
    }

    @PostMapping("/apply")
    public ResponseEntity<UserDto> apply(@AuthenticationPrincipal UUID userId,
                                          @Valid @RequestBody SubscriptionApplyRequest request) {
        return ResponseEntity.ok(subscriptionService.applyForSubscription(
            userId, request.depositorName(), SubscriptionPlan.fromId(request.plan())));
    }

    /** 회원 텔레그램 연결. body: {"chatId": "123456789"} */
    @PostMapping("/telegram")
    public ResponseEntity<UserDto> linkTelegram(@AuthenticationPrincipal UUID userId,
                                                @RequestBody TelegramLinkRequest request) {
        return ResponseEntity.ok(subscriptionService.linkTelegram(userId, request.chatId()));
    }

    /** 회원 텔레그램 연결 해제. */
    @DeleteMapping("/telegram")
    public ResponseEntity<UserDto> unlinkTelegram(@AuthenticationPrincipal UUID userId) {
        return ResponseEntity.ok(subscriptionService.unlinkTelegram(userId));
    }

    public record TelegramLinkRequest(String chatId) {}
}
