package com.bitman.justbuy.controller;

import com.bitman.justbuy.service.FormulaHistoryService;
import com.bitman.justbuy.util.KoreanMarketCalendar;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.time.*;
import java.util.UUID;

@RestController
public class FormulaHistoryController {
    private final SubscriptionAccessGuard guard;
    private final FormulaHistoryService history;

    public FormulaHistoryController(SubscriptionAccessGuard guard, FormulaHistoryService history) {
        this.guard = guard;
        this.history = history;
    }

    @GetMapping("/api/analysis/formula-agent/{strategy:eight-signal|riemann}/history")
    public ResponseEntity<FormulaHistoryService.History> history(@AuthenticationPrincipal UUID userId,
            @PathVariable("strategy") String strategy, @RequestParam(value = "date", required = false) String date) {
        guard.requirePro(userId);
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Seoul"));
        LocalDate day = select(today, date);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(history.read(strategy, today, day, date == null));
    }

    static LocalDate select(LocalDate today, String date) {
        if (date == null) return KoreanMarketCalendar.isTradingDay(today) ? today
            : KoreanMarketCalendar.previousTradingDay(today);
        if ("today".equals(date)) return today;
        if ("previous".equals(date)) return KoreanMarketCalendar.previousTradingDay(today);
        try {
            if (date.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
                LocalDate day = LocalDate.parse(date);
                if (day.getYear() > 0 && !day.isAfter(today)) return day;
            }
        } catch (DateTimeException ignored) { /* invalid calendar date */ }
        throw new ApiException(HttpStatus.BAD_REQUEST, "오늘까지의 날짜를 YYYY-MM-DD 형식으로 선택해 주세요.");
    }
}
