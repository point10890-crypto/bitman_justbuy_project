package com.bitman.justbuy.service;

import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Update detected symbols after the entire UN session, independently of live scans and HTTP reads. */
@Service
public class FormulaHistoryClosing {
    private static final Logger log = LoggerFactory.getLogger(FormulaHistoryClosing.class);
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final LocalTime READY = LocalTime.of(20, 15);
    private static final String CHART = "/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice";
    private static final int BATCH_SIZE = 100;
    private final KisApiService kis;
    private final FormulaHistoryService history;
    private final boolean enabled;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean running = new AtomicBoolean();
    private String cursor = "";

    public FormulaHistoryClosing(KisApiService kis, FormulaHistoryService history,
                                 @Value("${bitman.formula.live-enabled:true}") boolean enabled) {
        this.kis = kis;
        this.history = history;
        this.enabled = enabled;
    }

    ZonedDateTime now() {
        return ZonedDateTime.now(KST);
    }

    static LocalDate target(ZonedDateTime time) {
        var local = time.withZoneSameInstant(KST);
        var day = local.toLocalDate();
        if (KoreanMarketCalendar.isHoliday(day) || local.toLocalTime().isBefore(LocalTime.of(8, 0))) {
            return KoreanMarketCalendar.previousTradingDay(day);
        }
        return local.toLocalTime().isBefore(READY) ? null : day;
    }

    @EventListener(ApplicationReadyEvent.class)
    @Scheduled(cron = "0 15,35,55 20-23 * * *", zone = "Asia/Seoul")
    @Scheduled(cron = "0 15 6,7,12,16 * * *", zone = "Asia/Seoul")
    public void schedule() {
        if (!enabled || target(now()) == null || !running.compareAndSet(false, true)) return;
        try {
            worker.execute(() -> {
                try {
                    refresh();
                } catch (IOException | RuntimeException e) {
                    log.warn("Formula closing price update failed ({})", e.getClass().getSimpleName());
                } finally {
                    running.set(false);
                }
            });
        } catch (RejectedExecutionException stopped) {
            running.set(false);
        }
    }

    @PreDestroy
    void stop() {
        worker.shutdownNow();
    }

    void refresh() throws IOException {
        LocalDate day = target(now());
        if (!enabled || day == null) return;
        // Resume after the last attempted symbol even when early codes are persistently unavailable.
        String after = cursor;
        var codes = history.needsClosing(day).stream()
            .filter(code -> code != null && code.matches("[0-9A-Z]{6}"))
            .sorted(Comparator.comparing((String code) -> code.compareTo(after) <= 0).thenComparing(Comparator.naturalOrder()))
            .limit(BATCH_SIZE).toList();
        if (codes.isEmpty() || !kis.isAvailable()) return;

        String date = day.format(DateTimeFormatter.BASIC_ISO_DATE);
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(45);
        var closes = new LinkedHashMap<String, Long>();
        Instant fetchedAt = null;
        int errors = 0;
        for (String code : codes) {
            var start = now();
            if (Thread.currentThread().isInterrupted() || !day.equals(target(start))
                || KisRestThrottle.remaining(deadline) <= TimeUnit.SECONDS.toNanos(2)) break;
            cursor = code;
            var result = kis.fetchVerifiedReadOnly(CHART, "FHKST03010100", Map.of(
                "FID_COND_MRKT_DIV_CODE", "UN", "FID_INPUT_ISCD", code, "FID_PERIOD_DIV_CODE", "D",
                "FID_ORG_ADJ_PRC", "1", "FID_INPUT_DATE_1", date, "FID_INPUT_DATE_2", date), deadline);
            if (result == null || !"AVAILABLE".equals(result.status())) {
                if (++errors >= 4) break;
                continue;
            }
            errors = 0;
            Instant at = result.fetchedAt();
            if (at == null || at.isBefore(start.toInstant()) || at.isAfter(now().toInstant())) continue;
            long price = close(result.body(), code, date);
            if (price > 0) {
                closes.put(code, price);
                fetchedAt = at;
            }
        }
        if (!closes.isEmpty()) history.saveClosing(day, fetchedAt, closes);
        if (closes.size() < codes.size()) {
            log.info("Formula UN closing prices {} saved {} of {} scheduled symbols", day, closes.size(), codes.size());
        }
    }

    private static long close(JsonNode body, String code, String date) {
        if (body == null || !code.equals(body.path("output1").path("stck_shrn_iscd").asText())) return 0;
        var rows = body.path("output2");
        if (!rows.isArray() || rows.size() > 100) return 0;
        long price = 0;
        for (var row : rows) {
            var session = row.path("stck_bsop_date").asText();
            if (session.isBlank() && row.path("stck_clpr").asText().isBlank()) continue;
            if (!date.equals(session) || price != 0) return 0;
            long low = number(row, "stck_lwpr"), high = number(row, "stck_hgpr");
            long open = number(row, "stck_oprc"), close = number(row, "stck_clpr");
            if (low <= 0 || open < low || open > high || close < low || close > high
                || number(row, "acml_vol") <= 0) return 0;
            price = close;
        }
        return price;
    }

    private static long number(JsonNode row, String key) {
        String s = row.path(key).asText();
        return s.matches("[0-9]{1,18}") ? Long.parseLong(s) : 0;
    }
}
