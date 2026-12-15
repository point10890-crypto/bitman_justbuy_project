package com.bitman.justbuy.service;

import com.bitman.justbuy.dto.condition.ConditionSignalDto;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

class LeaderConditionEngineTest {

    private static final ZonedDateTime NOW =
        ZonedDateTime.of(2026, 6, 18, 10, 20, 0, 0, ZoneId.of("Asia/Seoul"));

    @Test
    void buildSignalsRanksDoubleNetBuyCandidatesAndExcludesEtps() {
        LeaderConditionEngine engine = new LeaderConditionEngine(null);

        List<KisApiService.ConditionCandidate> candidates = List.of(
            candidate("KODEX 레버리지", "122630", "18,500", "+4.0", 900_000, 600_000),
            candidate("알테오젠", "196170", "330,000", "+6.0", 900_000, 600_000),
            candidate("한화오션", "042660", "85,000", "+3.0", 200_000, 100_000),
            candidate("에코프로", "086520", "120,000", "+2.0", -50_000, 150_000)
        );

        List<ConditionSignalDto> signals = engine.buildSignals(candidates, NOW);

        assertThat(signals).hasSize(3);
        assertThat(signals).extracting(ConditionSignalDto::stockName)
            .doesNotContain("KODEX 레버리지");
        assertThat(signals.getFirst().stockName()).isEqualTo("알테오젠");
        assertThat(signals.getFirst().stockCode()).isEqualTo("196170");
        assertThat(signals.getFirst().section()).isEqualTo("leaders");
        assertThat(signals.getFirst().mode()).isEqualTo("FLOW_LEADER");
        assertThat(signals.getFirst().evidence()).contains("외국인+기관 쌍끌이 순매수");
        assertThat(signals.getFirst().capturedAt()).startsWith("2026-06-18T10:20:00");
    }

    @Test
    void singleSidedFlowIsFlaggedAsNotDoubleBuy() {
        LeaderConditionEngine engine = new LeaderConditionEngine(null);

        List<ConditionSignalDto> signals = engine.buildSignals(List.of(
            candidate("에코프로", "086520", "120,000", "+2.0", -50_000, 150_000)
        ), NOW);

        assertThat(signals).hasSize(1);
        assertThat(signals.getFirst().riskFlags()).contains("쌍끌이 미확인 — 단독 수급");
    }

    @Test
    void openAndIntervalJobsShareOneScanAndFreshnessCannotCrossSessions() {
        var kis = mock(KisApiService.class);
        var clock = mock(Clock.class);
        var engine = new LeaderConditionEngine(kis, null, clock);
        Instant open = Instant.parse("2026-12-16T00:00:45Z");
        when(clock.instant()).thenReturn(open.minusSeconds(46));
        engine.scheduledScan();
        verifyNoInteractions(kis);
        when(clock.instant()).thenReturn(open);
        when(kis.fetchDoubleNetBuyCandidates(anyInt(), eq(5))).thenReturn(List.of(
            candidate("테스트기업", "123450", "33,000", "+5.0", 400000, 500000)));
        engine.openingScan();
        engine.scheduledScan();
        verify(kis).fetchDoubleNetBuyCandidates(anyInt(), eq(5));
        assertThat(engine.latestFresh().orElseThrow().signals()).hasSize(1);
        when(clock.instant()).thenReturn(open.minusSeconds(1));
        assertThat(engine.latestFresh()).isEmpty();
        when(clock.instant()).thenReturn(open.plusSeconds(1201));
        assertThat(engine.latestFresh()).isEmpty();
        when(clock.instant()).thenReturn(Instant.parse("2026-12-16T06:29:55Z"));
        engine.scanNow();
        assertThat(engine.latestFresh()).isPresent();
        when(clock.instant()).thenReturn(Instant.parse("2026-12-16T06:30:01Z"));
        assertThat(engine.latestFresh()).isEmpty();
        when(clock.instant()).thenReturn(Instant.parse("2026-12-17T00:00:10Z"));
        assertThat(engine.latestFresh()).isEmpty();
    }

    @Test
    void doNotPublishIfVerificationFinishesAfterTheClose() {
        var kis = mock(KisApiService.class);
        var clock = mock(Clock.class);
        var engine = new LeaderConditionEngine(kis, null, clock);
        Instant start = Instant.parse("2026-12-16T06:29:50Z");
        when(clock.instant()).thenReturn(start, start.plusSeconds(2), start.plusSeconds(12));
        when(kis.fetchDoubleNetBuyCandidates(anyInt(), eq(5))).thenReturn(List.of(
            candidate("테스트기업", "123450", "33,000", "+5.0", 400000, 500000)));
        assertThat(engine.scanNow().sourceStatus()).isEqualTo("LEADER_WAITING");
        assertThat(engine.latest().signals()).isEmpty();
        assertThat(engine.latestFresh()).isEmpty();
    }

    @Test
    void freshTtlIsAtLeastTenMinutes() {
        assertThat(new LeaderConditionEngine(null).freshTtl())
            .isEqualTo(java.time.Duration.ofMinutes(20));
    }

    private static KisApiService.ConditionCandidate candidate(String name, String code, String price,
                                                              String change, long foreignNet, long institutionNet) {
        long total = foreignNet + institutionNet;
        return new KisApiService.ConditionCandidate(
            name, code, price, change, foreignNet, institutionNet, 0, total,
            "KIS OpenAPI", "테스트 후보");
    }
}
