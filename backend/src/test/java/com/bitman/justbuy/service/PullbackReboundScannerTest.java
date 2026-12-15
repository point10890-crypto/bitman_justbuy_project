package com.bitman.justbuy.service;

import com.bitman.justbuy.dto.condition.ConditionSignalDto;
import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class PullbackReboundScannerTest {
    private static final Instant NOW = Instant.parse("2026-12-15T01:00:00Z");
    private static final LocalDate SESSION = LocalDate.parse("2026-12-14");
    private final KisApiService kis = mock(KisApiService.class);
    private final KeywordPullbackCandidateSource source = mock(KeywordPullbackCandidateSource.class);
    private final StockUniverseService universe = mock(StockUniverseService.class);
    private final Clock clock = mock(Clock.class);
    private final AtomicReference<Instant> now = new AtomicReference<>(NOW);
    private final KisKeywordScreeningService screening = new KisKeywordScreeningService(
        kis, mock(KisSourceGateway.class), universe, clock);
    private final PullbackReboundScanner scanner = new PullbackReboundScanner(source, screening, kis, universe, clock);

    @BeforeEach
    void setUp() {
        when(kis.isAvailable()).thenReturn(true);
        when(clock.instant()).thenAnswer(call -> now.get());
        when(kis.fetchVerifiedReadOnly(anyString(), eq("FHKST03010100"), anyMap(), anyLong())).thenAnswer(call -> {
            Map<String, String> params = call.getArgument(2);
            assertThat(params).containsEntry("FID_ORG_ADJ_PRC", "0").containsEntry("FID_INPUT_DATE_2", "20261214");
            return bars(params.get("FID_INPUT_ISCD"));
        });
    }

    @AfterEach void close() { scanner.stop(); }

    private KisApiService.ReadOnlySnapshot bars(String code) {
        var body = new ObjectMapper().createObjectNode().put("rt_cd", "0");
        body.putObject("output1").put("stck_shrn_iscd", code).put("hts_kor_isnm", "테스트기업" + code);
        var rows = body.putArray("output2");
        LocalDate date = SESSION;
        long turnover = Long.parseLong(code) * 100_000L;
        for (int i = 0; i < 22; i++) {
            // 8% surge, 3% pullback, 1% rebound at inclusive boundaries.
            int close = switch (i) {
                case 4 -> 270000;
                case 1 -> 261900;
                case 0 -> code.equals("800000") ? 264518 : 264519;
                default -> 250000;
            };
            int open = i != 0 ? close : switch (code) {
                case "900000" -> close + 1; // 전일 종가보다 1% 올랐지만 시가보다 낮은 음봉
                case "910000" -> close;
                case "920000" -> 0;
                default -> 262000;
            };
            var row = rows.addObject().put("stck_bsop_date", date.format(DateTimeFormatter.BASIC_ISO_DATE))
                .put("stck_oprc", open).put("stck_hgpr", Math.max(open, close)).put("stck_lwpr", Math.min(open, close)).put("stck_clpr", close)
                .put("acml_vol", 80000);
            if (!code.equals("600000") || i != 20) {
                row.put("acml_tr_pbmn", i == 0 ? turnover : code.equals("700000") ? 4_999_999_999L : 5_000_000_000L);
            }
            date = KoreanMarketCalendar.previousTradingDay(date);
        }
        return new KisApiService.ReadOnlySnapshot("AVAILABLE", NOW, body);
    }

    @Test
    void ranksOnlyVerifiedMatchesByActualTurnoverWithPriceAndFourDatedChecks() {
        when(source.candidates(SESSION)).thenReturn(List.of("100000","100000","200000","400000","300000",
            "700000","800000","900005","invalid"));
        var result = scanner.scan(SESSION, NOW);
        assertThat(result.sourceStatus()).isEqualTo("PULLBACK_DAILY");
        assertThat(result.signals()).extracting(ConditionSignalDto::stockCode)
            .containsExactly("400000","300000","200000");
        var top = result.signals().getFirst();
        assertThat(top.capturedAt()).isEqualTo("2026-12-14");
        assertThat(top.capturePrice()).isEqualTo("264,519원");
        assertThat(top.currentPrice()).isEqualTo("-");
        assertThat(top.maxReturnPct()).isEqualTo("-");
        assertThat(top.conditionChecks()).extracting(c -> c.observedValue())
            .containsExactly("+8%", "-3%", "+1%", "시가 262,000원 → 종가 264,519원", "평균 50억 원 · 반등일 400억 원");
        assertThat(top.conditionChecks()).extracting(c -> c.observedAt())
            .containsExactly("2026-12-08","2026-12-11","2026-12-14","2026-12-14","2026-12-14");
        assertThat(top.conditionChecks().get(3)).satisfies(check -> {
            assertThat(check.id()).isEqualTo("technical.3");
            assertThat(check.criterion()).contains("양봉");
            assertThat(check.status()).isEqualTo("PASS");
        });
        verify(kis, times(6)).fetchVerifiedReadOnly(anyString(), anyString(), anyMap(), anyLong());
    }

    @Test
    void qualifyingRiseWithBearishOrFlatCandleIsNotAReboundAndInvalidOpenIsUnknown() {
        when(source.candidates(SESSION)).thenReturn(List.of("900000","910000"), List.of("920000"),
            List.of("100000","900000","910000","920000"));
        var negative = scanner.scan(SESSION, NOW);
        assertThat(negative.sourceStatus()).isEqualTo("PULLBACK_EMPTY");
        assertThat(negative.signals()).isEmpty();
        assertThat(scanner.scan(SESSION, NOW).sourceStatus()).isEqualTo("DATA_UNAVAILABLE");
        var mixed = scanner.scan(SESSION, NOW);
        assertThat(mixed.sourceStatus()).isEqualTo("PULLBACK_PARTIAL");
        assertThat(mixed.signals()).extracting(ConditionSignalDto::stockCode).containsExactly("100000");
    }

    @Test
    void separatesNoMatchIncompleteAndFailedMeasurementAndDoesNotPromoteAnExcludedStock() {
        when(source.candidates(SESSION)).thenReturn(List.of("700000", "800000", "500000"), List.of("600000"),
            List.of("100000", "600000"));
        when(universe.find("500000")).thenReturn(java.util.Optional.of(
            new StockUniverseService.Stock("500000", "제외기업", "KOSPI", "", List.of(), true)));
        assertThat(scanner.scan(SESSION, NOW).sourceStatus()).isEqualTo("PULLBACK_EMPTY");
        assertThat(scanner.scan(SESSION, NOW).sourceStatus()).isEqualTo("DATA_UNAVAILABLE");
        var partial = scanner.scan(SESSION, NOW);
        assertThat(partial.sourceStatus()).isEqualTo("PULLBACK_PARTIAL");
        assertThat(partial.signals()).extracting(ConditionSignalDto::stockCode).containsExactly("100000");
    }

    @Test
    void retriesOnlyMissingCandlesWithinOriginalDeadlineWithoutRepeatingVerifiedOnes() {
        var attempts = new java.util.ArrayList<String>();
        var deadlines = new java.util.HashSet<Long>();
        doAnswer(call -> {
            Map<String, String> params = call.getArgument(2);
            String code = params.get("FID_INPUT_ISCD");
            deadlines.add(call.getArgument(3));
            boolean firstRead = !attempts.contains(code);
            attempts.add(code);
            if (firstRead && code.equals("300000")) return new KisApiService.ReadOnlySnapshot("PROVIDER_ERROR", NOW, null);
            return bars(code);
        }).when(kis).fetchVerifiedReadOnly(anyString(), eq("FHKST03010100"), anyMap(), anyLong());
        when(source.candidates(SESSION)).thenReturn(List.of("300000","100000","900000","910000"));
        var result = scanner.scan(SESSION, NOW);
        assertThat(result.sourceStatus()).isEqualTo("PULLBACK_DAILY");
        assertThat(result.signals()).extracting(ConditionSignalDto::stockCode).containsExactly("300000","100000");
        assertThat(attempts).containsExactly("300000","100000","900000","910000","300000");
        assertThat(deadlines).hasSize(1);
    }

    @Test
    void fallbackRankingAlsoRequiresAllMeasuredDailyConditions() {
        var withRank = spy(screening);
        doReturn(new KisKeywordScreeningService.SeedBatch(List.of("100000","800000","900000","910000"),List.of(),List.of()))
            .when(withRank).preferredCodes(Set.of("PULLBACK_REBOUND"), NOW);
        var alternate = new PullbackReboundScanner(source, withRank, kis, universe, clock);
        try {
            var partial = alternate.scan(SESSION, NOW);
            assertThat(partial.sourceStatus()).isEqualTo("PULLBACK_PARTIAL");
            assertThat(partial.signals()).extracting(ConditionSignalDto::stockCode).containsExactly("100000");
        } finally {
            alternate.stop();
        }
    }

    @Test
    void requestsShareOneNonblockingScanAndNeverLabelTheOldDayAsNew() throws Exception {
        var release = new CountDownLatch(1);
        when(source.candidates(SESSION)).thenAnswer(call -> {
            release.await(5, TimeUnit.SECONDS);
            return List.of("100000");
        });
        when(source.candidates(SESSION.plusDays(1))).thenThrow(new IllegalStateException("offline"));
        try {
            scanner.warm();
            for (int i = 0; i < 4; i++) assertThat(scanner.latest().sourceStatus()).isEqualTo("PULLBACK_WAITING");
        } finally { release.countDown(); }
        await().atMost(5, TimeUnit.SECONDS).until(() -> "PULLBACK_DAILY".equals(scanner.latest().sourceStatus()));
        assertThat(scanner.latest().signals()).hasSize(1);
        verify(source, times(1)).candidates(SESSION);
        now.set(Instant.parse("2026-12-15T15:00:00Z"));
        var next = scanner.latest();
        assertThat(next.asOf()).isEqualTo("2026-12-15");
        assertThat(next.signals()).isEmpty();
        await().atMost(5, TimeUnit.SECONDS).until(() -> "DATA_UNAVAILABLE".equals(scanner.latest().sourceStatus()));
        verify(source, times(1)).candidates(SESSION.plusDays(1));
        now.set(now.get().plusSeconds(121));
        scanner.latest();
        verify(source, timeout(3000).times(2)).candidates(SESSION.plusDays(1));
    }
}
