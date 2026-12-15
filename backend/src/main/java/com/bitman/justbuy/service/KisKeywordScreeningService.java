package com.bitman.justbuy.service;

import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.bitman.justbuy.util.StockUniverseFilters;
import com.fasterxml.jackson.databind.JsonNode;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/** Ranked discovery and point-in-time technical measurements from real KIS responses. */
@Service
public class KisKeywordScreeningService {
    public static final String SOURCE = "KIS KRX 완료 수정 일봉 (전 거래일까지)";
    public static final String PULLBACK_REBOUND = "PULLBACK_REBOUND";
    public static final String HIGH_52W = "HIGH_52W";
    public static final String MA20_CROSS = "MA20_CROSS";
    public static final String VOLUME_UP = "VOLUME_UP";
    public static final String VOLUME_VS_AVG20 = "VOLUME_VS_AVG20";
    public static final int CANDIDATE_LIMIT = 24;

    private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");
    private static final DateTimeFormatter DAY = DateTimeFormatter.BASIC_ISO_DATE;
    private static final String DAILY_PATH = "/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice";
    private static final int PAGE_SIZE = 100;
    private static final int PULLBACK_DAYS = 22;
    private static final int MAX_PULLBACK_RETRIES = 3;
    private static final int RECENT_HIGH_DAYS = 5;
    private static final int HIGH_BASELINE_WEEKS = 52;
    private static final int RANK_LIMIT = 30;
    private static final int RANK_BUDGET_SECONDS = 8;
    private static final long DAILY_BUDGET_NANOS = TimeUnit.SECONDS.toNanos(15);
    private static final long REQUEST_RESERVE_NANOS = TimeUnit.SECONDS.toNanos(2);
    private static final Duration DAILY_CACHE_TTL = Duration.ofMinutes(10);
    private static final Duration RANK_MAX_AGE = Duration.ofSeconds(90);
    private static final BigDecimal HUNDRED = BigDecimal.valueOf(100);

    public record SeedBatch(List<String> codes, List<KeywordSearchDataService.Quote> quotes, List<String> sourceNotes) {
        public SeedBatch {
            codes = List.copyOf(codes);
            quotes = List.copyOf(quotes);
            sourceNotes = List.copyOf(sourceNotes);
        }
    }
    // 패턴의 근거와 거래대금을 같은 수정 일봉에서 얻는다. 설명 문장을 다시 파싱하지 않는다.
    public record PullbackObservation(String name, LocalDate surgeDay, LocalDate dipDay, BigDecimal surgeClose,
                                      BigDecimal dipClose, BigDecimal reboundOpen, BigDecimal reboundClose, String surgeRate,
                                      String dipRate, String reboundRate, BigDecimal turnover, BigDecimal average20) {}
    public record Measurement(BigDecimal value, LocalDate asOf, LocalDate eventDate, Instant fetchedAt,
                              String observedValue, PullbackObservation pullback) {
        public Measurement(BigDecimal value, LocalDate asOf, LocalDate eventDate, Instant fetchedAt, String observedValue) {
            this(value, asOf, eventDate, fetchedAt, observedValue, null);
        }
    }
    public record Batch(Map<String, Map<String, Measurement>> byCode, int examinedCount, boolean truncated) {
        public Batch { byCode = Map.copyOf(byCode); }
    }
    private record Seed(String code, KeywordSearchDataService.Quote quote) {}
    private record Bar(BigDecimal open, BigDecimal high, BigDecimal close, BigDecimal volume, Instant fetchedAt,
                       BigDecimal turnover, String name) {}
    private record PageKey(String code, LocalDate start, LocalDate end) {}

    private final KisApiService kis;
    private final KisSourceGateway gateway;
    private final StockUniverseService universe;
    private final Clock clock;
    private final Cache<PageKey, Map<LocalDate, Bar>> pages = Caffeine.newBuilder()
        .maximumSize(768).expireAfterWrite(DAILY_CACHE_TTL).build();

    @Autowired
    public KisKeywordScreeningService(KisApiService kis, KisSourceGateway gateway, StockUniverseService universe) {
        this(kis, gateway, universe, Clock.systemUTC());
    }

    KisKeywordScreeningService(KisApiService kis, KisSourceGateway gateway, StockUniverseService universe, Clock clock) {
        this.kis = kis;
        this.gateway = gateway;
        this.universe = universe;
        this.clock = clock;
    }

    public SeedBatch preferredCodes(Set<String> fields, Instant asOf) {
        if (!kis.isAvailable() || Thread.currentThread().isInterrupted()) {
            return new SeedBatch(List.of(), List.of(), List.of("KIS 순위 후보를 확인하지 못했습니다."));
        }
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(RANK_BUDGET_SECONDS);
        List<List<Seed>> sources = new ArrayList<>();
        List<String> notes = new ArrayList<>();
        if (fields.contains(HIGH_52W) && gateway.isEnabled()) sources.add(nearHigh(asOf, deadline, notes));
        if (fields.contains("FOREIGN_NET") || fields.contains("INSTITUTION_NET")) {
            sources.add(ranking(kis.fetchForeignNetBuyRankingSnapshot(RANK_LIMIT, deadline), "외국인 순매수", asOf, notes));
        }
        if (fields.contains(PULLBACK_REBOUND) || fields.contains(HIGH_52W) || fields.contains(MA20_CROSS)) {
            sources.add(ranking(kis.fetchRealtimeGainersRankingSnapshot(RANK_LIMIT, deadline), "상승률", asOf, notes));
        }
        if (fields.contains(HIGH_52W)) {
            sources.add(ranking(kis.fetchRealtimeTurnoverRankingSnapshot(RANK_LIMIT, deadline), "거래대금", asOf, notes));
        }
        if (fields.contains(PULLBACK_REBOUND) || fields.contains(MA20_CROSS)) {
            sources.add(ranking(kis.fetchRealtimeVolumeRankingSnapshot(RANK_LIMIT, deadline), "거래량", asOf, notes));
        }

        Map<String, KeywordSearchDataService.Quote> ordered = new LinkedHashMap<>();
        for (int i = 0; i < RANK_LIMIT; i++) {
            for (List<Seed> source : sources) {
                if (i < source.size()) {
                    Seed seed = source.get(i);
                    ordered.putIfAbsent(seed.code(), seed.quote());
                }
            }
        }
        return new SeedBatch(new ArrayList<>(ordered.keySet()), ordered.values().stream().filter(Objects::nonNull).toList(), notes);
    }

    public Batch measure(List<String> orderedCodes, Set<String> fields, Instant asOf) {
        boolean wantPullback = fields.contains(PULLBACK_REBOUND);
        boolean wantHigh = fields.contains(HIGH_52W);
        if (!wantPullback && !wantHigh && !fields.contains(MA20_CROSS)) return new Batch(Map.of(), 0, false);
        List<String> codes = orderedCodes.stream().filter(KisKeywordScreeningService::validCode).distinct().toList();
        LocalDate last = completedSession(asOf);
        if (last == null || !kis.isAvailable()) return new Batch(Map.of(), 0, !codes.isEmpty());
        List<LocalDate> sessions = sessions(last, wantHigh);
        long deadline = System.nanoTime() + DAILY_BUDGET_NANOS;
        int examined = 0;
        Map<String, Map<String, Measurement>> out = new LinkedHashMap<>();
        for (String code : codes) {
            if (examined == CANDIDATE_LIMIT || Thread.currentThread().isInterrupted() || !within(deadline)) break;
            examined++;
            Map<String, Measurement> values = measureOne(code, sessions, fields, deadline);
            if (!values.isEmpty()) out.put(code, Map.copyOf(values));
        }
        // A brief KIS interruption can leave a few gaps. Spend only the remaining budget,
        // after all candidates had a first chance. Zero (a verified non-match) is final.
        if (fields.equals(Set.of(PULLBACK_REBOUND)) && examined == codes.size() && !out.isEmpty()
            && examined - out.size() <= MAX_PULLBACK_RETRIES) {
            for (String code : codes) {
                if (out.containsKey(code)) continue;
                if (Thread.currentThread().isInterrupted() || !within(deadline)) break;
                var retry = measureOne(code, sessions, fields, deadline);
                if (!retry.isEmpty()) out.put(code, Map.copyOf(retry));
            }
        }
        return new Batch(out, examined, examined < codes.size());
    }

    private Map<String, Measurement> measureOne(String code, List<LocalDate> sessions, Set<String> fields, long deadline) {
        boolean wantPullback = fields.contains(PULLBACK_REBOUND);
        boolean wantHigh = fields.contains(HIGH_52W);
        Map<LocalDate, Bar> bars = new HashMap<>();
        Map<String, Measurement> values = new LinkedHashMap<>();
        for (int start = 0; start < sessions.size(); start += PAGE_SIZE) {
            List<LocalDate> days = sessions.subList(start, Math.min(start + PAGE_SIZE, sessions.size()));
            Map<LocalDate, Bar> page = readPage(code, days, deadline);
            bars.putAll(page);
            if (start == 0 && fields.contains(MA20_CROSS)) {
                measureMovingAverage(sessions, bars, fields, values);
            }
            if (start == 0 && wantPullback) {
                Measurement pullback = pullback(sessions, bars);
                if (pullback != null) values.put(PULLBACK_REBOUND, pullback);
            }
            if (page.size() != days.size()) break;
        }
        if (wantHigh && bars.size() == sessions.size()) values.put(HIGH_52W, recentHigh(sessions, bars));
        return values;
    }

    private Map<LocalDate, Bar> readPage(String code, List<LocalDate> days, long deadline) {
        PageKey key = new PageKey(code, days.getLast(), days.getFirst());
        Map<LocalDate, Bar> cached = pages.getIfPresent(key);
        if (cached != null) return cached;
        if (Thread.currentThread().isInterrupted() || !within(deadline)) return Map.of();
        var response = kis.fetchVerifiedReadOnly(DAILY_PATH, "FHKST03010100", Map.of(
            "FID_COND_MRKT_DIV_CODE", "J", "FID_INPUT_ISCD", code, "FID_PERIOD_DIV_CODE", "D", "FID_ORG_ADJ_PRC", "0",
            "FID_INPUT_DATE_1", DAY.format(key.start()), "FID_INPUT_DATE_2", DAY.format(key.end())), deadline);
        if (response == null || !"AVAILABLE".equals(response.status()) || response.body() == null || response.fetchedAt() == null
            || response.fetchedAt().isAfter(clock.instant())
            || !response.fetchedAt().atZone(SEOUL).toLocalDate().isAfter(key.end())) return Map.of();
        JsonNode body = response.body();
        JsonNode rows = body.path("output2");
        if (!"0".equals(body.path("rt_cd").asText()) || !code.equals(body.path("output1").path("stck_shrn_iscd").asText())
            || !rows.isArray() || rows.size() > PAGE_SIZE) return Map.of();

        String name = body.path("output1").path("hts_kor_isnm").asText("").trim();
        Set<LocalDate> expected = Set.copyOf(days);
        Set<LocalDate> seen = new HashSet<>();
        Map<LocalDate, Bar> parsed = new HashMap<>();
        for (JsonNode row : rows) {
            String rawDay = row.path("stck_bsop_date").asText("");
            if (rawDay.isBlank() && row.path("stck_clpr").asText("").isBlank()) continue;
            LocalDate day;
            try { day = LocalDate.parse(rawDay, DAY); }
            catch (DateTimeParseException ignored) { return Map.of(); }
            if (!expected.contains(day) || !seen.add(day)) return Map.of();
            Bar bar = parseBar(row, response.fetchedAt(), name);
            if (bar != null) parsed.put(day, bar);
        }
        Map<LocalDate, Bar> result = Map.copyOf(parsed);
        if (result.size() == days.size()) pages.put(key, result);
        return result;
    }

    private static Bar parseBar(JsonNode row, Instant fetchedAt, String name) {
        BigDecimal open = positiveInteger(row.path("stck_oprc").asText()), high = positiveInteger(row.path("stck_hgpr").asText());
        BigDecimal low = positiveInteger(row.path("stck_lwpr").asText()), close = positiveInteger(row.path("stck_clpr").asText());
        BigDecimal volume = positiveInteger(row.path("acml_vol").asText());
        if (open == null || high == null || low == null || close == null || volume == null
            || high.compareTo(open.max(close)) < 0 || low.compareTo(open.min(close)) > 0) return null;
        return new Bar(open, high, close, volume, fetchedAt, positiveInteger(row.path("acml_tr_pbmn").asText()), name);
    }

    /** Newest session first. The two moving averages each include their own closing price. */
    private static void measureMovingAverage(List<LocalDate> sessions, Map<LocalDate, Bar> observations,
                                              Set<String> fields, Map<String, Measurement> values) {
        List<Bar> bars = sessions.subList(0, 21).stream().map(observations::get).toList();
        if (bars.contains(null)) return;
        BigDecimal twenty = BigDecimal.valueOf(20);
        Bar latest = bars.getFirst(), prior = bars.get(1);
        BigDecimal previousTotal = bars.subList(1, 21).stream().map(Bar::close).reduce(BigDecimal.ZERO, BigDecimal::add);
        BigDecimal previousMa = previousTotal.divide(twenty);
        BigDecimal latestMa = previousTotal.subtract(bars.getLast().close()).add(latest.close()).divide(twenty);
        boolean crossed = prior.close().compareTo(previousMa) <= 0 && latest.close().compareTo(latestMa) > 0;
        LocalDate day = sessions.getFirst();
        Instant fetched = mostRecentFetch(bars);
        String prices = sessions.get(1) + " 종가 " + prior.close() + "원 / 20일선 " + previousMa
            + "원 → " + day + " 종가 " + latest.close() + "원 / 20일선 " + latestMa + "원";
        values.put(MA20_CROSS, new Measurement(crossed ? BigDecimal.ONE : BigDecimal.ZERO, day,
            crossed ? day : null, fetched, prices));
        if (fields.contains(VOLUME_UP)) {
            boolean increased = latest.volume().compareTo(prior.volume()) > 0;
            values.put(VOLUME_UP, new Measurement(increased ? BigDecimal.ONE : BigDecimal.ZERO,
                day, increased ? day : null, fetched, prior.volume() + "주 → " + latest.volume() + "주 ("
                + change(latest.volume(), prior.volume()) + ")"));
        }
        if (fields.contains(VOLUME_VS_AVG20)) {
            BigDecimal mean = bars.subList(1, 21).stream().map(Bar::volume)
                .reduce(BigDecimal.ZERO, BigDecimal::add).divide(twenty);
            BigDecimal ratio = latest.volume().divide(mean, java.math.MathContext.DECIMAL128);
            values.put(VOLUME_VS_AVG20, new Measurement(ratio, day, day, fetched,
                latest.volume() + "주 / 직전 20거래일 평균 " + mean + "주 ("
                    + ratio.setScale(4, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString() + "배)"));
        }
    }

    private static Measurement pullback(List<LocalDate> sessions, Map<LocalDate, Bar> byDay) {
        List<LocalDate> window = sessions.subList(0, PULLBACK_DAYS);
        List<Bar> bars = window.stream().map(byDay::get).toList();
        if (bars.contains(null)) return null;
        LocalDate last = window.getFirst();
        Instant fetchedAt = mostRecentFetch(bars);
        BigDecimal surge = null;
        LocalDate surgeDay = null;
        BigDecimal beforeSurge = null;
        for (int i = 0; i < PULLBACK_DAYS - 1; i++) {
            BigDecimal close = bars.get(i).close(), prior = bars.get(i + 1).close();
            if (compareRatio(close, prior, 130) > 0 || compareRatio(close, prior, 70) < 0) return null;
            if (i >= 2 && compareRatio(close, prior, 108) >= 0 && (surge == null || close.compareTo(surge) > 0)) {
                surge = close;
                surgeDay = window.get(i);
                beforeSurge = prior;
            }
        }
        if (surge == null) return new Measurement(BigDecimal.ZERO, last, null, fetchedAt,
            "완료 일봉 t-20~t-2에서 전일 대비 8% 이상 급등 없음");
        BigDecimal previous = bars.get(1).close(), latest = bars.getFirst().close(), open = bars.getFirst().open();
        // 전일 대비 상승과 당일 양봉은 별개다. 갭 상승 후 밀린 음봉·도지는 제외한다.
        int body = latest.compareTo(open);
        boolean pass = compareRatio(previous, surge, 90) >= 0 && compareRatio(previous, surge, 97) <= 0
            && compareRatio(latest, previous, 101) >= 0 && body > 0;
        String observation = surgeDay + " 급등일 종가 " + surge.toPlainString() + "원 · 눌림 "
            + change(previous, surge) + " · 완료일 등락 " + change(latest, previous)
            + " · " + (body > 0 ? "양봉" : body == 0 ? "도지" : "음봉")
            + " (시가 " + open.toPlainString() + "원 → 종가 " + latest.toPlainString() + "원)";
        if (!pass) return new Measurement(BigDecimal.ZERO, last, null, fetchedAt, observation);
        List<BigDecimal> priorAmounts = bars.subList(1, 21).stream().map(Bar::turnover).toList();
        BigDecimal average20 = priorAmounts.contains(null) ? null : priorAmounts.stream()
            .reduce(BigDecimal.ZERO, BigDecimal::add).divide(BigDecimal.valueOf(20));
        var details = new PullbackObservation(bars.getFirst().name(), surgeDay, window.get(1), surge,
            previous, open, latest, change(surge, beforeSurge), change(previous, surge), change(latest, previous),
            bars.getFirst().turnover(), average20);
        return new Measurement(BigDecimal.ONE, last, last, fetchedAt, observation, details);
    }

    private static Measurement recentHigh(List<LocalDate> sessions, Map<LocalDate, Bar> byDay) {
        LocalDate last = sessions.getFirst();
        Instant fetchedAt = mostRecentFetch(byDay.values());
        for (int i = 0; i < RECENT_HIGH_DAYS; i++) {
            LocalDate date = sessions.get(i), cutoff = date.minusWeeks(HIGH_BASELINE_WEEKS);
            BigDecimal priorHigh = sessions.subList(i + 1, sessions.size()).stream().takeWhile(day -> !day.isBefore(cutoff))
                .map(byDay::get).map(Bar::high).max(BigDecimal::compareTo).orElseThrow();
            BigDecimal high = byDay.get(date).high();
            if (high.compareTo(priorHigh) > 0) {
                return new Measurement(BigDecimal.ONE, last, date, fetchedAt,
                    date + " 고가 " + high.toPlainString() + "원 > 직전 52주 최고가 " + priorHigh.toPlainString() + "원");
            }
        }
        return new Measurement(BigDecimal.ZERO, last, null, fetchedAt, "최근 5거래일 각각 직전 52주 최고가 돌파 없음");
    }

    private List<Seed> ranking(KisApiService.SourceBatch<KisApiService.RankedStock> batch, String label,
                               Instant asOf, List<String> notes) {
        if (batch == null || !validRankTime(batch.fetchedAt(), asOf)) {
            notes.add("KIS " + label + " 순위 후보를 확인하지 못했습니다.");
            return List.of();
        }
        Map<String, Seed> seeds = new LinkedHashMap<>();
        for (var row : batch.rows().stream().limit(RANK_LIMIT).toList()) {
            if (!StockUniverseFilters.isKoreanSpotEquity(row.name(), row.code())) continue;
            BigDecimal price = positiveInteger(row.currentPrice());
            if (price == null) continue;
            StockUniverseService.Stock stock = universe.find(row.code()).orElse(null);
            if (stock != null && stock.excluded()) continue;
            BigDecimal volume = number(row.volume(), "[0-9]{1,18}");
            String rate = row.changeRate() == null ? null : row.changeRate().replaceFirst("%$", "");
            BigDecimal change = number(rate, "[+-]?[0-9]{1,4}(?:\\.[0-9]{1,6})?");
            var quote = new KeywordSearchDataService.Quote(row.code(), row.name().trim(), stock == null ? "UNKNOWN" : stock.market(),
                price, change, volume, null, "KIS OpenAPI", batch.fetchedAt(), null);
            seeds.putIfAbsent(row.code(), new Seed(row.code(), quote));
        }
        if (!batch.complete()) notes.add("KIS " + label + " 순위 응답을 일부 확인했습니다.");
        return List.copyOf(seeds.values());
    }

    private List<Seed> nearHigh(Instant asOf, long deadline, List<String> notes) {
        Map<String, String> params = Map.ofEntries(
            Map.entry("fid_aply_rang_vol", "0"), Map.entry("fid_cond_mrkt_div_code", "J"),
            Map.entry("fid_cond_scr_div_code", "20187"), Map.entry("fid_div_cls_code", "0"),
            Map.entry("fid_input_cnt_1", "0"), Map.entry("fid_input_cnt_2", "10"),
            Map.entry("fid_prc_cls_code", "0"), Map.entry("fid_input_iscd", "0000"),
            Map.entry("fid_trgt_cls_code", "0"), Map.entry("fid_trgt_exls_cls_code", "0"),
            Map.entry("fid_aply_rang_prc_1", "0"), Map.entry("fid_aply_rang_prc_2", "1000000"));
        var result = gateway.fetch("/uapi/domestic-stock/v1/ranking/near-new-highlow", "FHPST01870000", params, deadline);
        if (result == null || !"AVAILABLE".equals(result.status()) || !validRankTime(result.fetchedAt(), asOf)
            || result.body() == null || !"0".equals(result.body().path("rt_cd").asText())
            || !result.body().path("output").isArray()) {
            notes.add("KIS 신고가 근접 순위 후보를 확인하지 못했습니다.");
            return List.of();
        }
        JsonNode rows = result.body().path("output");
        Map<String, Seed> seeds = new LinkedHashMap<>();
        for (int i = 0; i < Math.min(RANK_LIMIT, rows.size()); i++) {
            JsonNode row = rows.get(i);
            String code = row.path("mksc_shrn_iscd").asText();
            if (!validCode(code)) continue;
            var stock = universe.find(code).filter(candidate -> !candidate.excluded()).orElse(null);
            if (stock == null || !StockUniverseFilters.isKoreanSpotEquity(stock.name(), code)) continue;
            BigDecimal price = positiveInteger(row.path("stck_prpr").asText());
            BigDecimal change = number(row.path("prdy_ctrt").asText(), "[+-]?[0-9]{1,4}(?:\\.[0-9]{1,6})?");
            if (change != null && Set.of("4", "5").contains(row.path("prdy_vrss_sign").asText())) change = change.abs().negate();
            BigDecimal volume = number(row.path("acml_vol").asText(), "[0-9]{1,18}");
            var quote = price == null ? null : new KeywordSearchDataService.Quote(code, stock.name(), stock.market(),
                price, change, volume, null, "KIS OpenAPI", result.fetchedAt(), null);
            seeds.merge(code, new Seed(code, quote), (first, other) -> first.quote() == null ? other : first);
        }
        return List.copyOf(seeds.values());
    }

    private boolean validRankTime(Instant fetchedAt, Instant asOf) {
        Instant now = clock.instant();
        return fetchedAt != null && !fetchedAt.isAfter(now) && !fetchedAt.isBefore(now.minus(RANK_MAX_AGE))
            && !fetchedAt.isAfter(asOf.plusSeconds(RANK_BUDGET_SECONDS));
    }

    private LocalDate completedSession(Instant asOf) {
        Instant now = clock.instant();
        // KIS same-date daily bars can still change during the evening session.
        return KoreanMarketCalendar.previousTradingDay((asOf.isAfter(now) ? now : asOf).atZone(SEOUL).toLocalDate());
    }

    private static List<LocalDate> sessions(LocalDate last, boolean wantHigh) {
        List<LocalDate> list = new ArrayList<>();
        LocalDate date = last;
        int recent = wantHigh ? RECENT_HIGH_DAYS : PULLBACK_DAYS;
        for (int i = 0; i < recent; i++) {
            list.add(date);
            date = KoreanMarketCalendar.previousTradingDay(date);
        }
        if (!wantHigh) return list;
        LocalDate cutoff = list.getLast().minusWeeks(HIGH_BASELINE_WEEKS);
        for (; !date.isBefore(cutoff); date = KoreanMarketCalendar.previousTradingDay(date)) list.add(date);
        return list;
    }

    private static boolean within(long deadline) { return KisRestThrottle.remaining(deadline) > REQUEST_RESERVE_NANOS; }
    private static boolean validCode(String code) { return code != null && code.matches("[0-9]{6}"); }
    private static Instant mostRecentFetch(Collection<Bar> bars) {
        return bars.stream().map(Bar::fetchedAt).max(Instant::compareTo).orElseThrow();
    }
    private static int compareRatio(BigDecimal value, BigDecimal base, int percentage) {
        return value.multiply(HUNDRED).compareTo(base.multiply(BigDecimal.valueOf(percentage)));
    }
    private static String change(BigDecimal value, BigDecimal base) {
        BigDecimal change = value.subtract(base).multiply(HUNDRED).divide(base, 2, RoundingMode.HALF_UP).stripTrailingZeros();
        return (change.signum() > 0 ? "+" : "") + change.toPlainString() + "%";
    }
    private static BigDecimal positiveInteger(String raw) {
        BigDecimal result = number(raw, "[0-9]{1,18}");
        return result != null && result.signum() > 0 ? result : null;
    }
    private static BigDecimal number(String raw, String pattern) {
        return raw != null && raw.matches(pattern) ? new BigDecimal(raw) : null;
    }
}
