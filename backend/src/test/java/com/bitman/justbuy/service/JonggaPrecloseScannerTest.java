package com.bitman.justbuy.service;

import com.bitman.justbuy.dto.condition.ConditionSignalDto;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.IntStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class JonggaPrecloseScannerTest {
    private static final Instant SCAN_AT = Instant.parse("2026-11-30T05:51:25Z");
    @TempDir Path data;
    private final KisApiService kis = mock(KisApiService.class);
    private final JonggaPrecloseKisSource source = mock(JonggaPrecloseKisSource.class);

    @BeforeEach
    void setDefaultSupplementalSources() {
        var empty = new KisApiService.SourceBatch<KisApiService.RankedStock>(List.of(), SCAN_AT, true);
        when(kis.fetchForeignNetBuyRankingSnapshot(eq(40), anyLong())).thenReturn(empty);
        when(kis.fetchRealtimeVolumeRankingSnapshot(eq(80), anyLong())).thenReturn(empty);
        when(kis.fetchRealtimeGainersRankingSnapshot(eq(80), anyLong())).thenReturn(empty);
    }

    @Test
    void evaluatesAQualifyingStockAtForeignRank27OutsideTheTurnoverRanking() {
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            IntStream.range(0, 6).mapToObj(i -> row("거래대금 후보 " + i, "10000" + i, "6")).toList(),
            SCAN_AT.minusSeconds(3), true));
        var foreignAt = SCAN_AT.minusSeconds(2);
        when(kis.fetchForeignNetBuyRankingSnapshot(eq(40), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            IntStream.range(0, 30).mapToObj(i -> i == 26
                ? new KisApiService.RankedStock("삼성E&A", "028050", "61200", "4.44", "1120847", 100000)
                : row("수급 후보 " + i, Integer.toString(200000 + i), i < 19 ? "6" : "13")).toList(),
            foreignAt, true));
        when(kis.fetchRealtimeVolumeRankingSnapshot(eq(80), anyLong())).thenReturn(new KisApiService.SourceBatch<>(List.of(
            row("거래량 후보", "300001", "5"), row("ETF 후보", "300002", "6")
        ), SCAN_AT.minusSeconds(4), true));
        when(kis.fetchRealtimeGainersRankingSnapshot(eq(80), anyLong())).thenReturn(new KisApiService.SourceBatch<>(List.of(
            row("상승률 후보", "300003", "6"), row("거래대금 후보 0", "100000", "6.10")
        ), SCAN_AT.minusSeconds(5), true));
        when(source.load(anyString(), eq(SCAN_AT), anyLong())).thenReturn(Optional.empty());
        when(source.load(eq("028050"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(samsungEaObservation()));
        var scanner = scanner(SCAN_AT);

        scanner.scanNow();

        var section = scanner.section().orElseThrow();
        assertThat(section.signals()).extracting(ConditionSignalDto::stockCode).containsExactly("028050");
        assertThat(section.signals().getFirst().conditionChecks()).anySatisfy(check -> {
            assertThat(check.id()).isEqualTo("technical.3");
            assertThat(check.observedAt()).isEqualTo(foreignAt.toString());
            assertThat(check.source()).isEqualTo("KIS 외국인 순매수 순위");
        });
        verify(source).load(eq("028050"), eq(SCAN_AT), anyLong());
        verify(source).load(eq("100000"), eq(SCAN_AT), anyLong());
        var saved = saved();
        assertThat(saved.candidateCount()).isEqualTo(32);
        assertThat(saved.consideredCount()).isEqualTo(32);
        assertThat(saved.rankingCoverage()).hasSize(4);
        assertThat(saved.assessments()).anyMatch(a -> a.stockCode().equals("028050")
            && a.rankingSource().equals("FOREIGN_NET_BUY") && a.rankingFetchedAt().equals(foreignAt));
    }

    @Test
    void measuresCandidatesAndPreservesTheSelectionAcrossARestart() {
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(row("상승 폭은 크지만 과열", "000660", "19"), row("측정된 후보", "005930", "6"),
                row("분봉 부족", "005380", "6")), SCAN_AT.minusSeconds(2), true));
        when(source.load(eq("005930"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observation()));
        var scanner = scanner(SCAN_AT);

        scanner.scanNow();

        var live = scanner.section().orElseThrow();
        assertThat(live.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_PARTIAL");
        assertThat(live.signals()).extracting(ConditionSignalDto::stockCode).containsExactly("005930");
        var pick = live.signals().getFirst();
        assertThat(pick.currentPrice()).isEqualTo("10,600");
        assertThat(pick.highPrice()).isEqualTo("-");
        assertThat(pick.conditionChecks()).anyMatch(check -> check.id().equals("technical.0") && check.status().equals("PASS"));

        var closingReview = scanner(Instant.parse("2026-11-30T06:31:00Z")).section().orElseThrow();
        assertThat(closingReview.signals()).isEqualTo(live.signals());
        assertThat(closingReview.asOf()).isEqualTo(live.asOf());
        var nextDay = scanner(Instant.parse("2026-12-01T05:39:00Z")).section().orElseThrow();
        assertThat(nextDay.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_WAITING");
        assertThat(nextDay.signals()).isEmpty();
    }

    /** Members act between 15:00 and the closing auction: the final 14:51 selection must stay on the card. */
    @Test
    void publishesBeforeThreePmAndKeepsTheFinalSelectionUntilTheAuction() {
        assertThat(SCAN_AT.atZone(java.time.ZoneId.of("Asia/Seoul")).toLocalTime()).isBefore(java.time.LocalTime.of(15, 0));
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(row("측정된 후보", "005930", "6")), SCAN_AT.minusSeconds(2), true));
        when(source.load(eq("005930"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observation()));
        var scanner = scanner(SCAN_AT);
        scanner.scanNow();
        var live = scanner.section().orElseThrow();
        assertThat(live.signals()).isNotEmpty();

        for (String now : List.of("2026-11-30T06:00:00Z", "2026-11-30T06:19:30Z")) {   // 15:00, 15:19:30 KST
            var later = scanner(Instant.parse(now)).section().orElseThrow();
            assertThat(later.sourceStatus()).isEqualTo(live.sourceStatus());
            assertThat(later.signals()).isEqualTo(live.signals());
        }
    }

    @Test
    void distinguishesWaitingAndDelayedFromACompletedScanWithNoMatches() {
        for (String now : List.of("2026-12-03T01:00:00Z", "2026-12-03T05:41:33Z")) {
            var waiting = scanner(Instant.parse(now)).section().orElseThrow();
            assertThat(waiting.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_WAITING");
            assertThat(waiting.asOf()).isNull();
            assertThat(waiting.signals()).isEmpty();
        }
        var delayed = scanner(Instant.parse("2026-12-03T05:42:30Z")).section().orElseThrow();
        assertThat(delayed.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_DELAYED");
        assertThat(delayed.asOf()).isNull();
        assertThat(delayed.signals()).isEmpty();
        verifyNoInteractions(kis, source);
    }

    @Test
    void preservesTheEarlierFullTopThreeWhenLaterRankingDataIsUnavailable() {
        var earlierAt = SCAN_AT.minusSeconds(300);
        var rows = List.of(row("삼성전자", "005930", "6"), row("SK하이닉스", "000660", "6"), row("현대차", "005380", "6"));
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong()))
            .thenReturn(new KisApiService.SourceBatch<>(rows, earlierAt, true), KisApiService.SourceBatch.unavailable());
        when(source.load(anyString(), eq(earlierAt), anyLong())).thenReturn(Optional.of(observation(earlierAt, 10650, 15_000_000_000L)));
        var firstRound = scanner(earlierAt);
        firstRound.scanNow();
        var earlier = firstRound.section().orElseThrow();
        assertThat(earlier.signals()).hasSize(3);

        var missedFinal = scanner(Instant.parse("2026-11-30T05:52:20Z")).section().orElseThrow();
        assertThat(missedFinal.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_RETAINED");
        assertThat(missedFinal.signals()).isEqualTo(earlier.signals());

        var later = scanner(Instant.parse("2026-11-30T05:53:00Z"));
        later.scheduledScan();
        assertThat(saved().status()).isEqualTo("CLOSING_PRECLOSE_UNAVAILABLE");
        assertThat(saved().signals()).isEmpty();
        later.scheduledScan();
        scanner(Instant.parse("2026-11-30T05:54:35Z")).scheduledScan();
        verify(kis, times(2)).fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong());
        for (var reader : List.of(later, scanner(Instant.parse("2026-11-30T06:31:00Z")))) {
            var retained = reader.section().orElseThrow();
            assertThat(retained.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_RETAINED");
            assertThat(retained.asOf()).isEqualTo(earlier.asOf());
            assertThat(retained.signals()).isEqualTo(earlier.signals());
        }
    }

    @Test
    void recoversAPartialTopThreeExactlyOnceAndRetainsItIfTheRetryLosesEvidence() {
        Instant retryAt = Instant.parse("2026-11-30T05:53:00Z");
        var rows = List.of(row("삼성전자", "005930", "6"), row("SK하이닉스", "000660", "6"), row("현대차", "005380", "6"));
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong()))
            .thenReturn(new KisApiService.SourceBatch<>(rows, SCAN_AT, false),
                new KisApiService.SourceBatch<>(rows, retryAt, true));
        when(source.load(anyString(), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observation()));
        when(source.load(eq("005930"), eq(retryAt), anyLong()))
            .thenReturn(Optional.of(observation(retryAt, 10650, 15_000_000_000L)));
        var first = scanner(SCAN_AT);
        first.scheduledScan();
        var partial = first.section().orElseThrow();
        assertThat(partial.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_PARTIAL");
        assertThat(partial.signals()).hasSize(3);

        var recovery = scanner(retryAt);
        recovery.scheduledScan();
        recovery.scheduledScan();
        scanner(retryAt.plusSeconds(95)).scheduledScan();

        assertThat(saved().minuteCutoff()).isEqualTo(retryAt);
        assertThat(saved().signals()).hasSize(1);
        var retained = recovery.section().orElseThrow();
        assertThat(retained.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_RETAINED");
        assertThat(retained.signals()).isEqualTo(partial.signals());
        assertThat(retained.asOf()).isEqualTo(partial.asOf());
        verify(kis, times(2)).fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong());
        verify(source, times(3)).load(anyString(), eq(retryAt), anyLong());
    }

    @Test
    void skipsRecoveryForACompleteFinalTopThree() {
        var rows = List.of(row("삼성전자", "005930", "6"), row("SK하이닉스", "000660", "6"), row("현대차", "005380", "6"));
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong()))
            .thenReturn(new KisApiService.SourceBatch<>(rows, SCAN_AT, true));
        when(source.load(anyString(), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observation()));
        scanner(SCAN_AT).scheduledScan();
        assertThat(saved().status()).isEqualTo("CLOSING_PRECLOSE");
        assertThat(saved().signals()).hasSize(3);

        scanner(Instant.parse("2026-11-30T05:53:00Z")).scheduledScan();

        verify(kis).fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong());
        assertThat(saved().minuteCutoff()).isEqualTo(SCAN_AT);
    }

    @Test
    void doesNotRepeatADelayedRecoveryAfterAnExceptionBeforePublication() {
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenThrow(new IllegalStateException());
        var scanner = scanner(Instant.parse("2026-11-30T05:54:35Z"));

        scanner.scheduledScan();
        scanner.scheduledScan();

        verify(kis).fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong());
        verifyNoInteractions(source);
    }

    @Test
    void doesNotRepeatRecoveryWhenItReturnsAPartialTopThree() {
        Instant retryAt = Instant.parse("2026-11-30T05:53:00Z");
        var rows = List.of(row("삼성전자", "005930", "6"), row("SK하이닉스", "000660", "6"), row("현대차", "005380", "6"));
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong()))
            .thenReturn(KisApiService.SourceBatch.unavailable(), new KisApiService.SourceBatch<>(rows, retryAt, true));
        when(source.load(anyString(), eq(retryAt), anyLong())).thenReturn(Optional.of(observation(retryAt, 10650, 15_000_000_000L)));
        scanner(SCAN_AT).scanNow();
        assertThat(saved().signals()).isEmpty();

        var recovery = scanner(retryAt);
        recovery.scheduledScan();
        recovery.scheduledScan();

        assertThat(saved().minuteCutoff()).isEqualTo(retryAt);
        // The default supplemental rankings are 95 seconds old at the recovery cutoff.
        assertThat(saved().status()).isEqualTo("CLOSING_PRECLOSE_PARTIAL");
        assertThat(saved().signals()).hasSize(3);
        verify(kis, times(2)).fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong());
    }

    @Test
    void usesVerifiedRelaxedRowsToFillSlotsAfterStrictCandidates() {
        var strict = row("삼성전자", "005930", "6");
        var relaxed = row("KH바텍", "060720", "5.28");
        var unknown = row("분봉 미확인", "005380", "6");
        when(source.load(eq("060720"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(relaxedObservation()));
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(relaxed, unknown), SCAN_AT, true));
        var scanner = scanner(SCAN_AT);

        scanner.scanNow();

        var section = scanner.section().orElseThrow();
        assertThat(section.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_PARTIAL");
        assertThat(section.signals()).singleElement().satisfies(signal -> {
            assertThat(signal.stockCode()).isEqualTo("060720");
            assertThat(signal.status()).isEqualTo("마감 전 완화 후보");
            assertThat(signal.conditionChecks()).allMatch(check -> "PASS".equals(check.status()));
        });
        assertThat(saved().strictMatchCount()).isZero();
        assertThat(saved().relaxedMatchCount()).isEqualTo(1);
        assertThat(saved().watchMatchCount()).isZero();
        assertThat(scanner(Instant.parse("2026-11-30T06:31:00Z")).section().orElseThrow().signals()).isEqualTo(section.signals());

        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(relaxed, strict), SCAN_AT, true));
        when(source.load(eq("005930"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observation()));

        scanner.scanNow();

        assertThat(scanner.section().orElseThrow().signals()).extracting(ConditionSignalDto::stockCode)
            .containsExactly("005930", "060720");
        assertThat(saved().strictMatchCount()).isEqualTo(1);
        assertThat(saved().relaxedMatchCount()).isEqualTo(1);
        assertThat(saved().watchMatchCount()).isZero();
    }

    @Test
    void restoresPreviousStrategySnapshotsWithoutReevaluatingTheirFrozenSignals() throws Exception {
        var session = data.resolve("jongga-preclose").resolve("2026-11-30");
        Files.createDirectories(session);
        var previous = new ObjectMapper().findAndRegisterModules().createObjectNode()
            .put("schemaVersion", 1).put("strategy", "KRX_PRECLOSE_V1").put("date", "2026-11-30")
            .put("minuteCutoff", SCAN_AT.toString()).put("publishedAt", SCAN_AT.toString())
            .put("status", "CLOSING_PRECLOSE_PARTIAL");
        previous.putArray("signals");
        Files.writeString(session.resolve(SCAN_AT.toEpochMilli() + ".json"), previous.toString());

        var restored = scanner(Instant.parse("2026-11-30T06:31:00Z")).section().orElseThrow();

        assertThat(restored.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_PARTIAL");
        assertThat(restored.signals()).isEmpty();
        assertThat(saved().strictMatchCount()).isNull();
        assertThat(saved().relaxedMatchCount()).isNull();
        verifyNoInteractions(kis, source);
    }

    @Test
    void separatesSameDayReplayFromTheOriginalEmptyScanAndDoesNotWriteIt() throws Exception {
        var session = data.resolve("jongga-preclose").resolve("2026-11-30");
        Files.createDirectories(session);
        var mapper = new ObjectMapper().findAndRegisterModules();
        var original = mapper.createObjectNode()
            .put("schemaVersion", 1).put("strategy", "KRX_PRECLOSE_V1").put("date", "2026-11-30")
            .put("minuteCutoff", SCAN_AT.toString()).put("publishedAt", SCAN_AT.plusSeconds(2).toString())
            .put("status", "CLOSING_PRECLOSE_PARTIAL");
        original.putArray("signals");
        var assessments = original.putArray("assessments");
        var assessment = assessments.addObject()
            .put("stockCode", "060720").put("stockName", "KH바텍").put("dayChangePct", 5.28)
            .put("rankingSource", "TURNOVER").put("rankingFetchedAt", SCAN_AT.toString());
        var observation = relaxedObservation();
        assessment.set("observation", mapper.valueToTree(observation));
        assessment.set("judgement", mapper.valueToTree(JonggaPrecloseStrategy.evaluate(observation.facts(), 5.28, SCAN_AT)));
        var lateAssessment = assessment.deepCopy().put("stockName", "마감 이후 자료").put("stockCode", "005930");
        lateAssessment.set("observation", mapper.valueToTree(new JonggaPrecloseKisSource.Observation(
            observation.facts(), SCAN_AT.plusSeconds(3), SCAN_AT)));
        assessments.add(lateAssessment);
        var file = session.resolve(SCAN_AT.plusSeconds(2).toEpochMilli() + ".json");
        String frozen = original.toString();
        Files.writeString(file, frozen);

        assertThat(scanner(Instant.parse("2026-11-30T06:29:00Z")).section().orElseThrow().signals()).isEmpty();
        var replay = scanner(Instant.parse("2026-11-30T09:00:00Z")).section().orElseThrow();

        assertThat(replay.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_REPLAY");
        assertThat(replay.asOf()).isEqualTo("2026-11-30T14:51:25+09:00");
        assertThat(replay.signals()).singleElement().satisfies(row -> {
            assertThat(row.stockCode()).isEqualTo("060720");
            assertThat(row.capturePrice()).isEqualTo("17,140");
            assertThat(row.currentPrice()).isEqualTo("-");
            assertThat(row.capturedAt()).isNull();
        });
        assertThat(Files.readString(file)).isEqualTo(frozen);
        var nextDay = scanner(Instant.parse("2026-12-01T09:00:00Z")).section().orElseThrow();
        assertThat(nextDay.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_DELAYED");
        assertThat(nextDay.signals()).isEmpty();
        verifyNoInteractions(kis, source);
    }

    @Test
    void displaysWatchOnlyAfterStrictAndRelaxedHaveNoMatchesAndCanRecheckV2() throws Exception {
        String code = "009150";
        var observed = new JonggaPrecloseKisSource.Observation(JonggaPrecloseStrategyTest.samsungElectroFacts(
            SCAN_AT.truncatedTo(java.time.temporal.ChronoUnit.MINUTES)), SCAN_AT, SCAN_AT);
        when(source.load(eq(code), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observed));
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(row("삼성전기", code, "5.31")), SCAN_AT, true));
        var scanner = scanner(SCAN_AT);

        scanner.scanNow();

        assertThat(scanner.section().orElseThrow().signals()).singleElement().satisfies(signal -> {
            assertThat(signal.stockCode()).isEqualTo(code);
            assertThat(signal.status()).isEqualTo("마감 전 관찰 후보");
            assertThat(signal.currentPrice()).isEqualTo("-");
            assertThat(signal.capturedAt()).isNull();
        });
        assertThat(saved().strictMatchCount()).isZero();
        assertThat(saved().relaxedMatchCount()).isZero();
        assertThat(saved().watchMatchCount()).isEqualTo(1);

        var file = data.resolve("jongga-preclose").resolve("2026-11-30").resolve(SCAN_AT.toEpochMilli() + ".json");
        var mapper = new ObjectMapper().findAndRegisterModules();
        var frozen = (com.fasterxml.jackson.databind.node.ObjectNode) mapper.readTree(file.toFile());
        frozen.put("strategy", "KRX_PRECLOSE_V2").put("status", "CLOSING_PRECLOSE_PARTIAL").putArray("signals");
        frozen.remove("watchMatchCount");
        Files.writeString(file, frozen.toString());
        var replay = scanner(Instant.parse("2026-11-30T08:00:00Z")).section().orElseThrow();
        assertThat(replay.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_REPLAY");
        assertThat(replay.signals()).singleElement().satisfies(signal -> {
            assertThat(signal.stockCode()).isEqualTo(code);
            assertThat(signal.status()).isEqualTo("마감 전 관찰 후보");
            assertThat(signal.capturePrice()).isEqualTo("990,000");
            assertThat(signal.capturedAt()).isNull();
        });
        assertThat(Files.readString(file)).isEqualTo(frozen.toString());
    }

    @Test
    void fillsThreeSlotsWithDeduplicatedMeasuredRowsAndPreservesTierPriorityInReplay() throws Exception {
        var samsung = row("삼성전기", "009150", "5.31");
        var newPower = row("뉴파워프라즈마", "144960", "5.90");
        var hpsp = row("HPSP", "403870", "4.92");
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(hpsp, newPower, samsung, row("분봉 미확인", "005380", "8")), SCAN_AT, true));
        when(kis.fetchForeignNetBuyRankingSnapshot(eq(40), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(samsung, newPower), SCAN_AT, true));
        Instant cutoff = SCAN_AT.truncatedTo(java.time.temporal.ChronoUnit.MINUTES);
        when(source.load(eq("009150"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(
            new JonggaPrecloseKisSource.Observation(JonggaPrecloseStrategyTest.samsungElectroFacts(cutoff), SCAN_AT, SCAN_AT)));
        when(source.load(eq("144960"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(rankObservation("144960", cutoff)));
        when(source.load(eq("403870"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(rankObservation("403870", cutoff)));
        var scanner = scanner(SCAN_AT);

        scanner.scanNow();

        var live = scanner.section().orElseThrow();
        assertThat(live.signals()).extracting(ConditionSignalDto::stockCode).containsExactly("009150", "144960", "403870");
        assertThat(live.signals()).extracting(ConditionSignalDto::status)
            .containsExactly("마감 전 관찰 후보", "마감 전 순위 후보", "마감 전 순위 후보");
        assertThat(live.signals().get(1).conditionChecks()).anyMatch(check -> "FAIL".equals(check.status()));

        var file = data.resolve("jongga-preclose").resolve("2026-11-30").resolve(SCAN_AT.toEpochMilli() + ".json");
        var mapper = new ObjectMapper().findAndRegisterModules();
        var frozen = (com.fasterxml.jackson.databind.node.ObjectNode) mapper.readTree(file.toFile());
        frozen.put("strategy", "KRX_PRECLOSE_V2").putArray("signals");
        frozen.remove("watchMatchCount");
        frozen.remove("rankMatchCount");
        Files.writeString(file, frozen.toString());
        var replay = scanner(Instant.parse("2026-11-30T08:00:00Z")).section().orElseThrow();
        assertThat(replay.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_REPLAY");
        assertThat(replay.signals()).extracting(ConditionSignalDto::stockCode, ConditionSignalDto::status, ConditionSignalDto::capturePrice)
            .containsExactlyElementsOf(live.signals().stream().map(row ->
                org.assertj.core.groups.Tuple.tuple(row.stockCode(), row.status(), row.capturePrice())).toList());
        assertThat(Files.readString(file)).isEqualTo(frozen.toString());
    }

    @Test
    void separatesVerifiedZeroFromUnavailableAndDoesNotScanInTheAuction() {
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(
            new KisApiService.SourceBatch<>(List.of(), SCAN_AT, true));
        var scanner = scanner(SCAN_AT);
        scanner.scanNow();
        assertThat(scanner.section().orElseThrow().sourceStatus()).isEqualTo("CLOSING_PRECLOSE_EMPTY");
        assertThat(scanner(Instant.parse("2026-11-30T06:21:00Z")).section().orElseThrow().sourceStatus())
            .isEqualTo("CLOSING_PRECLOSE_LAST_EMPTY");
        verifyNoInteractions(source);

        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(KisApiService.SourceBatch.unavailable());
        scanner.scanNow();
        assertThat(scanner.section().orElseThrow().sourceStatus()).isEqualTo("CLOSING_PRECLOSE_UNAVAILABLE");
        scanner(Instant.parse("2026-11-30T06:21:00Z")).scanNow();
        verifyNoInteractions(source);
    }

    @Test
    void putsStrongerClosingPositionFirstWhenTheConfirmedSetupsTie() {
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(row("거래대금 우위", "005930", "6"), row("고가에 더 가까움", "000660", "6")), SCAN_AT, true));
        when(source.load(eq("005930"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observation(10850, 25_000_000_000L)));
        when(source.load(eq("000660"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observation()));
        var scanner = scanner(SCAN_AT);

        scanner.scanNow();

        assertThat(scanner.section().orElseThrow().signals()).extracting(ConditionSignalDto::stockCode)
            .containsExactly("000660", "005930");
    }

    @Test
    void leavesKnownNonStandardSessionsToTheExistingFeed() {
        var scanner = scanner(Instant.parse("2026-11-19T05:51:25Z"));
        scanner.scanNow();
        assertThat(scanner.section()).isEmpty();
        verifyNoInteractions(kis, source);
    }

    @Test
    void fallsBackToUsableRankingsAndIgnoresStaleOrOutdatedRows() {
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(KisApiService.SourceBatch.unavailable());
        when(kis.fetchForeignNetBuyRankingSnapshot(eq(40), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(row("온전한 후보", "000660", "6"), row("오래된 등락률", "005930", "8")),
            SCAN_AT.minusSeconds(5), true));
        when(kis.fetchRealtimeVolumeRankingSnapshot(eq(80), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(row("오래된 순위", "005380", "6")), SCAN_AT.minusSeconds(91), true));
        when(kis.fetchRealtimeGainersRankingSnapshot(eq(80), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            List.of(row("새로운 등락률", "005930", "13")), SCAN_AT, true));
        when(source.load(eq("000660"), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observation()));
        var scanner = scanner(SCAN_AT);

        scanner.scanNow();

        var result = scanner.section().orElseThrow();
        assertThat(result.sourceStatus()).isEqualTo("CLOSING_PRECLOSE_PARTIAL");
        assertThat(result.signals()).extracting(ConditionSignalDto::stockCode).containsExactly("000660");
        assertThat(saved().assessments()).extracting(JonggaPrecloseScanner.Assessment::stockCode, JonggaPrecloseScanner.Assessment::dayChangePct)
            .containsExactly(org.assertj.core.groups.Tuple.tuple("000660", 6.0), org.assertj.core.groups.Tuple.tuple("005930", 13.0));
        verify(source, times(2)).load(anyString(), eq(SCAN_AT), anyLong());
    }

    @Test
    void sharesSixtySecondsWithRankingsAndDoesNotStartAnotherCandidateWithLessThanTwoSecondsLeft() {
        var nanos = new AtomicLong(1000L);
        long deadline = nanos.get() + Duration.ofSeconds(60).toNanos();
        var scanner = new JonggaPrecloseScanner(kis, source, new ObjectMapper().findAndRegisterModules(), data,
            Clock.fixed(SCAN_AT, ZoneOffset.UTC), "", nanos::get);
        var rows = List.of(row("삼성전자", "005930", "6"), row("SK하이닉스", "000660", "6"));
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), eq(deadline)))
            .thenReturn(new KisApiService.SourceBatch<>(rows, SCAN_AT, true));
        when(source.load(eq("005930"), eq(SCAN_AT), eq(deadline))).thenAnswer(invocation -> {
            nanos.set(deadline - Duration.ofMillis(1999).toNanos());
            return Optional.of(observation());
        });

        scanner.scanNow();

        verify(kis).fetchRealtimeTurnoverRankingSnapshot(eq(30), eq(deadline));
        verify(source).load(anyString(), eq(SCAN_AT), anyLong());
        var snapshot = saved();
        assertThat(snapshot.status()).isEqualTo("CLOSING_PRECLOSE_PARTIAL");
        assertThat(snapshot.consideredCount()).isEqualTo(1);
        assertThat(snapshot.candidateCount()).isEqualTo(2);
        assertThat(snapshot.signals()).extracting(ConditionSignalDto::stockCode).containsExactly("005930");
    }

    @Test
    void keepsABoundedScanPartialWhenEligibleCandidatesRemainUnchecked() {
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            IntStream.range(0, 30).mapToObj(i -> row("거래대금 후보 " + i, Integer.toString(100000 + i), "6")).toList(),
            SCAN_AT, true));
        when(kis.fetchForeignNetBuyRankingSnapshot(eq(40), anyLong())).thenReturn(new KisApiService.SourceBatch<>(
            IntStream.range(0, 8).mapToObj(i -> row("수급 후보 " + i, Integer.toString(200000 + i), "6")).toList(),
            SCAN_AT, true));
        when(source.load(anyString(), eq(SCAN_AT), anyLong())).thenReturn(Optional.of(observation(15000, 15_000_000_000L)));
        var scanner = scanner(SCAN_AT);

        scanner.scanNow();

        var snapshot = saved();
        assertThat(snapshot.status()).isEqualTo("CLOSING_PRECLOSE_PARTIAL");
        assertThat(snapshot.candidateCount()).isEqualTo(38);
        assertThat(snapshot.consideredCount()).isEqualTo(32);
        assertThat(snapshot.signals()).hasSize(3).allMatch(signal -> "마감 전 순위 후보".equals(signal.status()));
        verify(source, times(32)).load(anyString(), eq(SCAN_AT), anyLong());
    }

    private JonggaPrecloseScanner.Snapshot saved() {
        return new JonggaPrecloseSnapshotStore(data.resolve("jongga-preclose"), new ObjectMapper().findAndRegisterModules())
            .read(LocalDate.of(2026, 11, 30)).orElseThrow();
    }

    private JonggaPrecloseScanner scanner(Instant at) {
        return new JonggaPrecloseScanner(kis, source, new ObjectMapper().findAndRegisterModules(), data,
            Clock.fixed(at, ZoneOffset.UTC), "2026-11-19");
    }

    private static KisApiService.RankedStock row(String name, String code, String gain) {
        return new KisApiService.RankedStock(name, code, "10600", gain, "2000000", 0);
    }

    private static JonggaPrecloseKisSource.Observation observation() {
        return observation(10650, 15_000_000_000L);
    }

    private static JonggaPrecloseKisSource.Observation relaxedObservation() {
        var cutoff = SCAN_AT.truncatedTo(java.time.temporal.ChronoUnit.MINUTES);
        var facts = new JonggaPrecloseStrategy.Facts(16030, 17460, 46_274_180_120L, 17600L,
            JonggaPrecloseStrategyTest.khVatecMinutes(cutoff));
        return new JonggaPrecloseKisSource.Observation(facts, SCAN_AT, SCAN_AT);
    }

    private static JonggaPrecloseKisSource.Observation rankObservation(String code, Instant cutoff) {
        // KIS completed bars 14:56–15:15 in the 2026-12-02 production snapshot.
        boolean newPower = "144960".equals(code);
        long[] closes = newPower ? new long[]{10840,10820,10840,10830,10790,10770,10740,10720,10720,10780,
            10760,10780,10780,10770,10790,10790,10790,10780,10760,10780} : new long[]{43800,43800,43900,43850,43750,
            43600,43600,43650,43650,43700,43650,43600,43650,43650,43600,43775,43700,43700,43750,43700};
        long[] volumes = newPower ? new long[]{2694,576,1484,409,5194,2498,9090,1377,2716,793,235,1060,3283,1518,609,
            1667,581,963,2603,2186} : new long[]{4728,1975,3089,4379,14308,13853,6411,5142,9793,2995,2376,2179,5905,3500,10718,
            2623,3705,2886,3015,5139};
        var minutes = IntStream.range(0, 20).mapToObj(i -> new JonggaPrecloseStrategy.Minute(
            cutoff.minusSeconds((20L - i) * 60), closes[i], volumes[i])).toList();
        var facts = newPower ? new JonggaPrecloseStrategy.Facts(10470,11200,12_973_245_145L,14750L,minutes)
            : new JonggaPrecloseStrategy.Facts(43000,45950,133_547_600_525L,43850L,minutes);
        return new JonggaPrecloseKisSource.Observation(facts, SCAN_AT, SCAN_AT);
    }

    private static JonggaPrecloseKisSource.Observation observation(long high, long turnover) {
        return observation(SCAN_AT, high, turnover);
    }

    private static JonggaPrecloseKisSource.Observation observation(Instant at, long high, long turnover) {
        var first = at.truncatedTo(java.time.temporal.ChronoUnit.MINUTES).minusSeconds(20 * 60);
        var minutes = IntStream.range(0, 20).mapToObj(i -> new JonggaPrecloseStrategy.Minute(
            first.plusSeconds(i * 60), i == 19 ? 10600L : 10500L + 5 * i, i >= 15 ? 150L : 100L)).toList();
        var facts = new JonggaPrecloseStrategy.Facts(10200, high, turnover, 10540L, minutes);
        return new JonggaPrecloseKisSource.Observation(facts, at, at);
    }

    private static JonggaPrecloseKisSource.Observation samsungEaObservation() {
        var first = Instant.parse("2026-11-30T05:31:00Z");
        // KIS completed minutes recorded 14:56–15:15 KST, shifted with the schedule to 14:31–14:50.
        long[] closes = {60800, 60900, 60900, 60800, 60900, 61000, 61100, 60900, 61000, 61000,
            61000, 61100, 61200, 61200, 61100, 61100, 61200, 61200, 61200, 61200};
        long[] volumes = {676, 5195, 4077, 848, 2152, 846, 8162, 5103, 4321, 1708,
            1860, 4195, 2385, 1062, 6856, 10780, 5810, 7802, 3634, 4065};
        var bars = IntStream.range(0, 20).mapToObj(i -> new JonggaPrecloseStrategy.Minute(
            first.plusSeconds(i * 60), closes[i], volumes[i])).toList();
        var facts = new JonggaPrecloseStrategy.Facts(58800, 61300, 67_595_936_750L, null, bars);
        return new JonggaPrecloseKisSource.Observation(facts, SCAN_AT, SCAN_AT);
    }
}
