package com.bitman.justbuy.service;

import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.bitman.justbuy.util.StockUniverseFilters;
import com.fasterxml.jackson.databind.JsonNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.format.ResolverStyle;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.concurrent.TimeUnit;

/** Verifies same-session KRX observations for the closing-session strategy. */
@Component
public class JonggaPrecloseKisSource {
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final LocalTime OPEN = LocalTime.of(9, 0);
    private static final LocalTime AUCTION_START = LocalTime.of(15, 20);
    private static final long MAX_OBSERVATION_SECONDS = 90;
    private static final DateTimeFormatter DAY = DateTimeFormatter.BASIC_ISO_DATE;
    private static final DateTimeFormatter MINUTE = DateTimeFormatter.ofPattern("HHmmss").withResolverStyle(ResolverStyle.STRICT);
    private static final String DAILY_PATH = "/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice";
    private static final String DAILY_TR = "FHKST03010100";
    private static final String SUPPLEMENT_PATH = "/uapi/domestic-stock/v1/quotations/inquire-time-dailychartprice";
    private static final String SUPPLEMENT_TR = "FHKST03010230";
    private static final int WINDOW = 20;
    private static final long HTTP_RESERVE = TimeUnit.SECONDS.toNanos(2);
    private static final Logger log = LoggerFactory.getLogger(JonggaPrecloseKisSource.class);

    enum Diagnostic {
        INVALID_REQUEST, BUDGET_EXCEEDED, DAILY_UNAVAILABLE, DAILY_IDENTITY, DAILY_INVALID,
        MINUTE_UNAVAILABLE, MINUTE_INVALID, SUPPLEMENT_UNAVAILABLE, SUPPLEMENT_IDENTITY,
        SUPPLEMENT_INVALID, SUPPLEMENT_CONFLICT, SUPPLEMENT_INCOMPLETE, RECOVERED, COMPLETE
    }

    record LoadResult(Diagnostic diagnostic, Observation observation) {
        static LoadResult failed(Diagnostic code) { return new LoadResult(code, null); }
    }

    public record Observation(JonggaPrecloseStrategy.Facts facts, Instant dailyFetchedAt, Instant minuteFetchedAt) {}

    private final KisApiService kis;
    private final Clock clock;

    @Autowired
    public JonggaPrecloseKisSource(KisApiService kis) {
        this(kis, Clock.systemUTC());
    }

    JonggaPrecloseKisSource(KisApiService kis, Clock clock) {
        this.kis = kis;
        this.clock = clock;
    }

    public Optional<Observation> load(String code, Instant asOf, long deadlineNanos) {
        var result = inspect(code, asOf, deadlineNanos);
        var observation = result.observation();
        String history = observation == null ? "NOT_ASSESSED" : observation.facts().prior20High() == null
            ? "PRIOR_20D_MISSING" : "PRIOR_20D_COMPLETE";
        Long zeroVolumeMinutes = observation == null ? null : observation.facts().minutes().stream()
            .filter(bar -> bar.volume() == 0).count();
        log.info("[JonggaPreclose] KIS cutoff={} result={} history={} zeroVolumeMinutes={}",
            asOf, result.diagnostic(), history, zeroVolumeMinutes);
        return Optional.ofNullable(observation);
    }

    LoadResult inspect(String code, Instant asOf, long deadlineNanos) {
        if (!StockUniverseFilters.isKrxStockCode(code) || asOf == null) return LoadResult.failed(Diagnostic.INVALID_REQUEST);
        LocalDate session = asOf.atZone(KST).toLocalDate();
        if (!KoreanMarketCalendar.isTradingDay(session) || !inSession(asOf, session))
            return LoadResult.failed(Diagnostic.INVALID_REQUEST);
        if (!canStart(asOf, session, deadlineNanos)) return LoadResult.failed(Diagnostic.BUDGET_EXCEEDED);

        var params = Map.of("FID_COND_MRKT_DIV_CODE", "J", "FID_INPUT_ISCD", code,
            "FID_INPUT_DATE_1", session.minusDays(100).format(DAY), "FID_INPUT_DATE_2", session.format(DAY),
            "FID_PERIOD_DIV_CODE", "D", "FID_ORG_ADJ_PRC", "1");
        var day = kis.fetchVerifiedReadOnly(DAILY_PATH, DAILY_TR, params, deadlineNanos);
        // Retry only a transport/provider failure before reading minutes. Keep the original
        // deadline, session and cutoff. Invalid OHLC or a short trading history stay unknown.
        if (day != null && "PROVIDER_ERROR".equals(day.status()) && canStart(asOf, session, deadlineNanos)) {
            day = kis.fetchVerifiedReadOnly(DAILY_PATH, DAILY_TR, params, deadlineNanos);
        }
        if (!canRead(asOf, session, deadlineNanos) || day != null && "BUDGET_EXCEEDED".equals(day.status()))
            return LoadResult.failed(Diagnostic.BUDGET_EXCEEDED);
        if (day == null || !"AVAILABLE".equals(day.status()) || !validFetch(day.fetchedAt(), asOf, session)
            || day.body() == null || !"0".equals(day.body().path("rt_cd").textValue()))
            return LoadResult.failed(Diagnostic.DAILY_UNAVAILABLE);
        var identity = day.body().path("output1");
        if (!code.equals(identity.path("stck_shrn_iscd").textValue())) return LoadResult.failed(Diagnostic.DAILY_IDENTITY);

        var dailyRows = dailyRows(day.body().path("output2"), session, code);
        if (dailyRows == null || !dailyRows.containsKey(session)) return LoadResult.failed(Diagnostic.DAILY_INVALID);
        var today = dailyRows.get(session);
        long open = number(today.path("stck_oprc"));
        long high = number(today.path("stck_hgpr"));
        long turnover = number(today.path("acml_tr_pbmn"));
        if (open <= 0 || high < open || turnover < 0) return LoadResult.failed(Diagnostic.DAILY_INVALID);

        if (!canStart(asOf, session, deadlineNanos)) return LoadResult.failed(Diagnostic.BUDGET_EXCEEDED);
        var intraday = kis.fetchMinuteEvidence(code, asOf, deadlineNanos);
        if (!canRead(asOf, session, deadlineNanos) || intraday != null && "BUDGET_EXCEEDED".equals(intraday.status()))
            return LoadResult.failed(Diagnostic.BUDGET_EXCEEDED);

        Instant cutoff = asOf.truncatedTo(ChronoUnit.MINUTES);
        Instant start = cutoff.minus(WINDOW, ChronoUnit.MINUTES);
        Instant minuteAt = null;
        Map<Instant, JonggaPrecloseStrategy.Minute> bars = new TreeMap<>();
        if (intraday != null && !code.equals(intraday.stockCode())) return LoadResult.failed(Diagnostic.MINUTE_INVALID);
        if (intraday != null && "AVAILABLE".equals(intraday.status())) {
            if (!validFetch(intraday.fetchedAt(), asOf, session)
                || !mergeMinutes(bars, intraday.rows(), code, cutoff, session, high))
                return LoadResult.failed(Diagnostic.MINUTE_INVALID);
            minuteAt = intraday.fetchedAt();
        } else if (intraday != null && !"PROVIDER_ERROR".equals(intraday.status())) {
            return LoadResult.failed(Diagnostic.MINUTE_UNAVAILABLE);
        }

        Diagnostic diagnostic = Diagnostic.COMPLETE;
        if (!hasWindow(bars, start)) {
            // Only missing observations can be recovered. Never use another session, fill a gap
            // with a synthetic tick, or let the supplementary source override a completed bar.
            if (!canStart(asOf, session, deadlineNanos)) return LoadResult.failed(Diagnostic.BUDGET_EXCEEDED);
            var extra = kis.fetchVerifiedReadOnly(SUPPLEMENT_PATH, SUPPLEMENT_TR, Map.of(
                "FID_COND_MRKT_DIV_CODE", "J", "FID_INPUT_ISCD", code, "FID_INPUT_DATE_1", session.format(DAY),
                "FID_INPUT_HOUR_1", asOf.atZone(KST).format(MINUTE),
                "FID_FAKE_TICK_INCU_YN", "N", "FID_PW_DATA_INCU_YN", "N"), deadlineNanos);
            if (!canRead(asOf, session, deadlineNanos) || extra != null && "BUDGET_EXCEEDED".equals(extra.status()))
                return LoadResult.failed(Diagnostic.BUDGET_EXCEEDED);
            if (extra == null || !"AVAILABLE".equals(extra.status()) || !validFetch(extra.fetchedAt(), asOf, session)
                || minuteAt != null && extra.fetchedAt().isBefore(minuteAt)
                || extra.body() == null || !"0".equals(extra.body().path("rt_cd").textValue()))
                return LoadResult.failed(Diagnostic.SUPPLEMENT_UNAVAILABLE);
            if (!sameStock(identity, extra.body().path("output1")))
                return LoadResult.failed(Diagnostic.SUPPLEMENT_IDENTITY);
            var rows = extra.body().path("output2");
            var additions = new TreeMap<Instant, JonggaPrecloseStrategy.Minute>();
            if (rows.size() > 120 || !mergeMinutes(additions, rows, code, cutoff, session, high))
                return LoadResult.failed(Diagnostic.SUPPLEMENT_INVALID);
            for (var bar : additions.values()) {
                var existing = bars.putIfAbsent(bar.startedAt(), bar);
                if (existing != null && !existing.equals(bar)) return LoadResult.failed(Diagnostic.SUPPLEMENT_CONFLICT);
            }
            if (!hasWindow(bars, start)) return LoadResult.failed(Diagnostic.SUPPLEMENT_INCOMPLETE);
            minuteAt = extra.fetchedAt();
            diagnostic = Diagnostic.RECOVERED;
        }
        var window = bars.values().stream().filter(bar -> !bar.startedAt().isBefore(start)).toList();
        var facts = new JonggaPrecloseStrategy.Facts(open, high, turnover, prior20High(dailyRows, session), window);
        if (!canRead(asOf, session, deadlineNanos)) return LoadResult.failed(Diagnostic.BUDGET_EXCEEDED);
        return new LoadResult(diagnostic, new Observation(facts, day.fetchedAt(), minuteAt));
    }

    private static boolean sameStock(JsonNode daily, JsonNode extra) {
        if (!extra.isObject()) return false;
        String expectedName = daily.path("hts_kor_isnm").textValue();
        String actualName = extra.path("hts_kor_isnm").textValue();
        boolean canMatchNames = expectedName != null && !expectedName.isBlank();
        boolean matchingNames = canMatchNames && actualName != null && expectedName.trim().equals(actualName.trim());
        // Some responses carry a company name only. Bind it to the code-verified daily response.
        if (!extra.has("stck_shrn_iscd")) return matchingNames;
        if (canMatchNames && actualName != null && !matchingNames) return false;
        return daily.path("stck_shrn_iscd").textValue().equals(extra.path("stck_shrn_iscd").textValue());
    }

    private static boolean hasWindow(Map<Instant, JonggaPrecloseStrategy.Minute> bars, Instant start) {
        for (int i = 0; i < WINDOW; i++) {
            if (!bars.containsKey(start.plus(i, ChronoUnit.MINUTES))) return false;
        }
        return true;
    }

    private boolean canStart(Instant asOf, LocalDate session, long deadlineNanos) {
        return KisRestThrottle.remaining(deadlineNanos) > HTTP_RESERVE && canRead(asOf, session, deadlineNanos);
    }

    private boolean canRead(Instant asOf, LocalDate session, long deadlineNanos) {
        Instant now = clock.instant();
        return !Thread.currentThread().isInterrupted() && KisRestThrottle.remaining(deadlineNanos) > 0
            && inSession(now, session) && !now.isBefore(asOf) && !now.isAfter(asOf.plusSeconds(MAX_OBSERVATION_SECONDS));
    }

    private boolean validFetch(Instant fetchedAt, Instant asOf, LocalDate session) {
        return fetchedAt != null && !fetchedAt.isBefore(asOf) && !fetchedAt.isAfter(clock.instant())
            && inSession(fetchedAt, session);
    }

    private static boolean inSession(Instant instant, LocalDate session) {
        var local = instant.atZone(KST);
        var time = local.toLocalTime();
        return local.toLocalDate().equals(session) && !time.isBefore(OPEN) && time.isBefore(AUCTION_START);
    }

    private static Map<LocalDate, JsonNode> dailyRows(JsonNode rows, LocalDate session, String code) {
        if (!rows.isArray()) return null;
        Map<LocalDate, JsonNode> byDate = new HashMap<>();
        for (JsonNode row : rows) {
            if (!row.isObject()) return null;
            // KIS may pad the daily response with empty rows.
            if (row.path("stck_bsop_date").asText().isBlank()
                && row.properties().stream().allMatch(field -> field.getValue().asText().isBlank())) continue;
            LocalDate date = date(row.path("stck_bsop_date"));
            if (date == null || date.isAfter(session) || !KoreanMarketCalendar.isTradingDay(date)
                || (row.has("stck_shrn_iscd") && !code.equals(row.path("stck_shrn_iscd").textValue()))
                || byDate.putIfAbsent(date, row) != null) return null;
        }
        return byDate;
    }

    private static Long prior20High(Map<LocalDate, JsonNode> dailyRows, LocalDate session) {
        LocalDate date = session;
        long recentHigh = 0;
        for (int i = 0; i < 20; i++) {
            date = KoreanMarketCalendar.previousTradingDay(date);
            JsonNode row = dailyRows.get(date);
            if (row == null) return null;
            long open = number(row.path("stck_oprc"));
            long high = number(row.path("stck_hgpr"));
            long low = number(row.path("stck_lwpr"));
            long close = number(row.path("stck_clpr"));
            if (low <= 0 || open < low || close < low || high < open || high < close) return null;
            recentHigh = Math.max(recentHigh, high);
        }
        return recentHigh;
    }

    private static boolean mergeMinutes(Map<Instant, JonggaPrecloseStrategy.Minute> byTime,
                                        JsonNode rows, String code, Instant cutoff, LocalDate session, long dailyHigh) {
        if (rows == null || !rows.isArray()) return false;
        for (JsonNode row : rows) {
            if (!session.equals(date(row.path("stck_bsop_date")))
                || (row.has("stck_shrn_iscd") && !code.equals(row.path("stck_shrn_iscd").textValue()))) return false;
            LocalTime time = minuteTime(row.path("stck_cntg_hour"));
            if (time == null || time.isBefore(OPEN)) return false;
            Instant startedAt = session.atTime(time).atZone(KST).toInstant();
            if (!startedAt.isBefore(cutoff)) continue;
            long close = number(row.path("stck_prpr"));
            long volume = number(row.path("cntg_vol"));
            // A reported zero is an observation. An absent quantity must never become zero.
            if (close <= 0 || close > dailyHigh || volume < 0) return false;
            var minute = new JonggaPrecloseStrategy.Minute(startedAt, close, volume);
            if (byTime.putIfAbsent(startedAt, minute) != null) return false;
        }
        return true;
    }

    private static LocalDate date(JsonNode node) {
        String value = node.textValue();
        if (value == null || !value.matches("[0-9]{8}")) return null;
        try {
            return LocalDate.parse(value, DAY);
        } catch (DateTimeParseException ignored) {
            return null;
        }
    }

    private static LocalTime minuteTime(JsonNode node) {
        String value = node.textValue();
        if (value == null || !value.matches("[0-9]{4}00")) return null;
        try {
            return LocalTime.parse(value, MINUTE);
        } catch (DateTimeParseException ignored) {
            return null;
        }
    }

    private static long number(JsonNode node) {
        String value = node.asText();
        if (!value.matches("[0-9]{1,19}")) return -1;
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException ignored) {
            return -1;
        }
    }
}
