package com.bitman.justbuy.service;

import com.bitman.justbuy.service.FormulaHistoryService.Quote;
import com.fasterxml.jackson.databind.JsonNode;

import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

/** Only the combined, server-side publication has both the final selections and their source prices. */
record FormulaHistorySnapshot(LocalDate day, long at, boolean eightPartial, boolean riemannPartial,
                              List<Hit> hits, Map<String, Quote> quotes) {
    record Hit(String strategy, String code, Quote quote, String evidence) {}
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");

    static FormulaHistorySnapshot from(LocalDate day, JsonNode result, Map<String, Quote> charts) {
        if (!"real".equals(result.path("environment").asText()) || !"UN".equals(result.path("market").asText())
            || !day.format(DateTimeFormatter.BASIC_ISO_DATE).equals(result.path("day").asText())) return null;
        Instant at = instant(result.path("snapshot_time")), oldest = instant(result.path("oldest_observed_at"));
        // The 15:29 scan may finish evaluating just after 15:30. Only accept in-session observations.
        if (at == null || oldest == null || !day.equals(at.atZone(KST).toLocalDate())
            || !FormulaLiveMonitor.inSession(oldest.atZone(KST))
            || oldest.isBefore(at.minusSeconds(360)) || oldest.isAfter(at)) return null;

        var prices = new HashMap<String, Quote>();
        charts.forEach((code, q) -> {
            if (code.matches("[A-Z0-9]{6}") && q.price() > 0 && !q.name().isBlank()
                && FormulaLiveMonitor.inSession(q.observedAt().atZone(KST))
                && !q.observedAt().isBefore(oldest) && !q.observedAt().isAfter(at)) prices.put(code, q);
        });
        if (prices.isEmpty()) return null;
        var hits = new ArrayList<Hit>();
        var riemann = result.path("riemann");
        boolean eightPartial = prices.size() != 421 || result.path("input_count").asInt(-1) != 421
            || result.path("archive_missing").asInt(-1) != 0 || !result.path("rows").isArray()
            || result.at("/counts/selected").asInt(-1) != result.path("rows").size();
        boolean riemannPartial = prices.size() != 421 || riemann.path("checked").asInt(-1) != 421
            || riemann.path("missing").asInt(-1) != 0 || !riemann.path("rows").isArray();
        var seen = new HashSet<String>();
        for (var row : result.path("rows")) {
            String code = row.path("code").asText();
            Quote quote = prices.get(code);
            var stats = row.at("/recent/all");
            if (quote == null || !quote.observedAt().equals(instant(row.path("observed_at")))
                || !stats.path("n").isIntegralNumber() || !stats.path("wins").isIntegralNumber()
                || !stats.path("rate").isNumber() || !stats.path("avg").isNumber()
                || !row.at("/recent/spaced/n").isIntegralNumber()
                || !row.path("selected").isBoolean() || !row.path("selected").asBoolean() || !seen.add(code)) {
                eightPartial = true;
                continue;
            }
            hits.add(new Hit("eight-signal", code, quote, String.format(Locale.ROOT,
                "원형 8신호 · 20봉 성과 통과 · 최근 %d건 중 %d승 (%.1f%%) · 평균 순수익률 %.2f%% · 비중복 %d건",
                stats.path("n").asInt(), stats.path("wins").asInt(), stats.path("rate").asDouble(),
                stats.path("avg").asDouble(), row.at("/recent/spaced/n").asInt())));
        }
        seen.clear();
        for (var row : riemann.path("rows")) {
            String code = row.path("code").asText();
            Quote chart = prices.get(code);
            Instant verified = instant(row.path("observed_at"));
            long close = row.path("close").asLong();
            if (chart == null || verified == null || verified.isBefore(chart.observedAt()) || verified.isAfter(at)
                || !FormulaLiveMonitor.inSession(verified.atZone(KST))
                || !row.path("strength").isNumber() || !row.path("pbr").isNumber() || !row.path("credit_ratio").isNumber()
                || !row.path("passed").isBoolean() || !row.path("passed").asBoolean()
                || close <= 0 || !seen.add(code)) {
                riemannPartial = true;
                continue;
            }
            // A/G/S/T and technical recheck used a later quote; never substitute the earlier chart price.
            var quote = new Quote(chart.name(), verified, close);
            prices.put(code, quote);
            hits.add(new Hit("riemann", code, quote, String.format(Locale.ROOT,
                "A~T 조건식 통과 · MACD 상향돌파 · 체결강도 %.1f%% · PBR %.2f배 · 신용잔고율 %.2f%%",
                row.path("strength").asDouble(), row.path("pbr").asDouble(), row.path("credit_ratio").asDouble())));
        }
        return new FormulaHistorySnapshot(day, at.toEpochMilli(), eightPartial, riemannPartial, hits, prices);
    }

    private static Instant instant(JsonNode field) {
        try { return Instant.parse(field.asText()); }
        catch (DateTimeException invalid) { return null; }
    }
}
