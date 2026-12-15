package com.bitman.justbuy.service;

import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.IntStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class KisKeywordScreeningServiceTest {
    private static final Instant AS_OF = Instant.parse("2026-12-01T06:10:20Z");
    private static final LocalDate LAST = LocalDate.parse("2026-11-30");
    private static final String CODE = "005930";
    private static final String HIGH = "HIGH_52W";
    private static final String PULLBACK = "PULLBACK_REBOUND";
    private static final DateTimeFormatter DATE = DateTimeFormatter.BASIC_ISO_DATE;
    private final KisApiService kis = mock(KisApiService.class);
    private final KisSourceGateway gateway = mock(KisSourceGateway.class);
    private final StockUniverseService universe = mock(StockUniverseService.class);
    private final KisKeywordScreeningService service = serviceAt(AS_OF);
    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void measuresPullbackAtInclusiveThresholdsUsingOnlyCompletedSessionsAndCachesIt() {
        when(kis.isAvailable()).thenReturn(true);
        var sessions = sessions(22);
        List<Map<String, String>> requests = new ArrayList<>();
        stubBars(sessions, Map.of(0, 264519L, 1, 261900L, 4, 270000L), null, CODE, requests);

        var result = service.measure(List.of(CODE, CODE), Set.of(PULLBACK), AS_OF);

        assertThat(result.examinedCount()).isEqualTo(1);
        assertThat(result.truncated()).isFalse();
        var measurement = result.byCode().get(CODE).get(PULLBACK);
        assertThat(measurement.value()).isEqualByComparingTo(BigDecimal.ONE);
        assertThat(measurement.asOf()).isEqualTo(LAST);
        assertThat(measurement.eventDate()).isEqualTo(LAST);
        assertThat(measurement.observedValue()).contains(sessions.get(4).toString(), "-3%", "+1%",
            "양봉", "시가 264518원", "종가 264519원");
        assertThat(service.measure(List.of(CODE), Set.of(PULLBACK), AS_OF)).isEqualTo(result);
        assertThat(requests).singleElement().satisfies(params -> assertThat(params)
            .containsEntry("FID_INPUT_DATE_2", "20261130").containsEntry("FID_ORG_ADJ_PRC", "0"));
        verifyNoInteractions(gateway);
    }

    @Test
    void appliesExactPrior52CalendarWeeksWithinFiveCompletedSessions() {
        when(kis.isAvailable()).thenReturn(true);
        var sessions = sessions(257);
        List<Map<String, String>> requests = new ArrayList<>();
        int baselineEdge = sessions.indexOf(sessions.get(3).minusWeeks(52));
        assertThat(sessions.stream().filter(day -> day.isBefore(LAST) && !day.isBefore(LAST.minusWeeks(52))).count()).isEqualTo(243);
        stubBars(sessions, Map.of(3, 253000L, baselineEdge, 252500L, baselineEdge + 1, 280000L), null, CODE, requests);

        var result = service.measure(List.of(CODE), Set.of(HIGH, PULLBACK), AS_OF);

        var high = result.byCode().get(CODE).get(HIGH);
        assertThat(high.value()).isEqualByComparingTo(BigDecimal.ONE);
        assertThat(high.eventDate()).isEqualTo(sessions.get(3));
        assertThat(high.observedValue()).contains("52주", "253000", "252500");
        assertThat(result.byCode().get(CODE).get(PULLBACK).value()).isEqualByComparingTo(BigDecimal.ZERO);
        assertThat(requests).extracting(params -> params.get("FID_INPUT_DATE_2"))
            .containsExactly(DATE.format(sessions.get(0)), DATE.format(sessions.get(100)), DATE.format(sessions.get(200)));
        LocalDate oldestBound = sessions.get(4).minusWeeks(52);
        while (!KoreanMarketCalendar.isTradingDay(oldestBound)) oldestBound = oldestBound.plusDays(1);
        assertThat(requests).extracting(params -> params.get("FID_INPUT_DATE_1"))
            .containsExactly(DATE.format(sessions.get(99)), DATE.format(sessions.get(199)), DATE.format(oldestBound));
    }

    @Test
    void keepsCurrentKstDayOutOfPatternEvidenceDuringEveningTrading() {
        when(kis.isAvailable()).thenReturn(true);
        Instant evening = AS_OF.plusSeconds(3 * 3600);
        var eveningService = serviceAt(evening);
        List<Map<String, String>> requests = new ArrayList<>();
        stubBars(sessions(22), Map.of(), null, CODE, requests);

        var observed = eveningService.measure(List.of(CODE), Set.of(PULLBACK), evening).byCode().get(CODE).get(PULLBACK);

        assertThat(observed.asOf()).isEqualTo(LAST);
        assertThat(requests).singleElement().satisfies(params -> assertThat(params).containsEntry("FID_INPUT_DATE_2", "20261130"));
    }

    @Test
    void tiedHighFailsAndMissingOldPageDoesNotSuppressIndependentlyMeasuredPullback() {
        when(kis.isAvailable()).thenReturn(true);
        var sessions = sessions(257);
        List<Map<String, String>> requests = new ArrayList<>();
        stubBars(sessions, Map.of(2, 260000L, 40, 260000L), null, CODE, requests);
        var tied = service.measure(List.of(CODE), Set.of(HIGH), AS_OF).byCode().get(CODE).get(HIGH);
        assertThat(tied.value()).isEqualByComparingTo(BigDecimal.ZERO);
        assertThat(tied.eventDate()).isNull();

        var anotherService = serviceAt(AS_OF);
        stubBars(sessions, Map.of(), sessions.get(200), CODE, requests);
        var partial = anotherService.measure(List.of(CODE), Set.of(HIGH, PULLBACK), AS_OF);
        assertThat(partial.byCode().get(CODE)).doesNotContainKey(HIGH);
        assertThat(partial.byCode().get(CODE).get(PULLBACK).value()).isEqualByComparingTo(BigDecimal.ZERO);
    }

    @Test
    void wrongStockIdentityAndUnexplainedLargeJumpNeverProduceAConditionValue() {
        when(kis.isAvailable()).thenReturn(true);
        List<Map<String, String>> requests = new ArrayList<>();
        stubBars(sessions(22), Map.of(), null, "000660", requests);
        assertThat(service.measure(List.of(CODE), Set.of(PULLBACK), AS_OF).byCode()).isEmpty();

        stubBars(sessions(22), Map.of(5, 400000L), null, CODE, requests);
        assertThat(service.measure(List.of(CODE), Set.of(PULLBACK), AS_OF).byCode()).isEmpty();
    }

    @Test
    void usesFreshRankingsForDiscoveryAndRetainsOfficialQuotesWithoutInventingMarketOrTime() {
        when(kis.isAvailable()).thenReturn(true);
        when(kis.fetchRealtimeGainersRankingSnapshot(eq(30), anyLong())).thenReturn(batch(AS_OF,
            stock("삼성전자", CODE, "260000", "+1.5%", "1500"), stock("LG전자", "066570", "80000", "-0.1%", "3000")));
        when(kis.fetchRealtimeVolumeRankingSnapshot(eq(30), anyLong())).thenReturn(batch(AS_OF,
            stock("SK하이닉스", "000660", "110000", "-0.5%", "2500"), stock("삼성전자", CODE, "260000", "+1.5%", "1500")));
        when(kis.fetchForeignNetBuyRankingSnapshot(eq(30), anyLong())).thenReturn(batch(AS_OF.minusSeconds(180),
            stock("현대차", "005380", "180000", "+0.2%", "1000")));

        var seeds = service.preferredCodes(Set.of(PULLBACK, HIGH, "FOREIGN_NET", "INSTITUTION_NET"), AS_OF);

        assertThat(seeds.codes()).containsExactly(CODE, "000660", "066570");
        assertThat(seeds.quotes()).extracting(KeywordSearchDataService.Quote::code).containsExactlyElementsOf(seeds.codes());
        assertThat(seeds.quotes().get(1)).satisfies(quote -> {
            assertThat(quote.source()).isEqualTo("KIS OpenAPI");
            assertThat(quote.fetchedAt()).isEqualTo(AS_OF);
            assertThat(quote.observedAt()).isNull();
            assertThat(quote.market()).isEqualTo("UNKNOWN");
            assertThat(quote.changePct()).isEqualByComparingTo("-0.5");
            assertThat(quote.tradingValueKrw()).isNull();
        });
        assertThat(seeds.sourceNotes()).anyMatch(note -> note.contains("외국인") && note.contains("확인"));
        verify(gateway, times(1)).isEnabled();
        verify(gateway, times(0)).fetch(anyString(), anyString(), anyMap(), anyLong());
    }

    @Test
    void highUsesBaseRankingsAndAddsVerifiedNearHighQuotesWhenLicensed() {
        when(kis.isAvailable()).thenReturn(true);
        when(kis.fetchRealtimeGainersRankingSnapshot(eq(30), anyLong())).thenReturn(batch(AS_OF,
            stock("지니언스", "263860", "50200", "+9.0", "60000")));
        when(kis.fetchRealtimeTurnoverRankingSnapshot(eq(30), anyLong())).thenReturn(batch(AS_OF,
            stock("삼성전자", CODE, "260000", "1.5", "1500")));

        assertThat(service.preferredCodes(Set.of(HIGH), AS_OF).codes()).containsExactly("263860", CODE);

        when(gateway.isEnabled()).thenReturn(true);
        ObjectNode body = mapper.createObjectNode().put("rt_cd", "0");
        var rows = body.putArray("output");
        rows.addObject().put("mksc_shrn_iscd", "180640").put("stck_prpr", "279500").put("prdy_ctrt", "1.25").put("prdy_vrss_sign", "5");
        rows.addObject().put("mksc_shrn_iscd", "263860");
        rows.addObject().put("mksc_shrn_iscd", "000001");
        when(gateway.fetch(anyString(), eq("FHPST01870000"), anyMap(), anyLong()))
            .thenReturn(new KisSourceGateway.Snapshot("AVAILABLE", AS_OF, body));
        when(universe.find("180640")).thenReturn(Optional.of(master("180640", "KOSPI")));
        when(universe.find("263860")).thenReturn(Optional.of(master("263860", "KOSDAQ")));

        var seeds = service.preferredCodes(Set.of(HIGH), AS_OF);

        assertThat(seeds.codes()).containsExactly("180640", "263860", CODE);
        assertThat(seeds.quotes()).extracting(KeywordSearchDataService.Quote::code).containsExactly("180640", "263860", CODE);
        assertThat(seeds.quotes().getFirst().market()).isEqualTo("KOSPI");
        assertThat(seeds.quotes().getFirst().changePct()).isEqualByComparingTo("-1.25");
    }

    @Test
    void reportsTheCandidateCapWithoutTurningAnUnmeasuredCandidateIntoAFailure() {
        when(kis.isAvailable()).thenReturn(true);
        List<String> codes = IntStream.rangeClosed(100000, 100025).mapToObj(Integer::toString).toList();

        var batch = service.measure(codes, Set.of(PULLBACK), AS_OF);

        assertThat(batch.examinedCount()).isEqualTo(24);
        assertThat(batch.truncated()).isTrue();
        assertThat(batch.byCode()).isEmpty();
        verify(kis, times(24)).fetchVerifiedReadOnly(anyString(), eq("FHKST03010100"), anyMap(), anyLong());
    }

    private void stubBars(List<LocalDate> sessions, Map<Integer, Long> closes, LocalDate omitted,
                          String observedCode, List<Map<String, String>> requests) {
        when(kis.fetchVerifiedReadOnly(anyString(), eq("FHKST03010100"), anyMap(), anyLong())).thenAnswer(answer -> {
            Map<String, String> params = answer.getArgument(2);
            requests.add(params);
            LocalDate start = LocalDate.parse(params.get("FID_INPUT_DATE_1"), DATE);
            LocalDate end = LocalDate.parse(params.get("FID_INPUT_DATE_2"), DATE);
            ObjectNode body = mapper.createObjectNode().put("rt_cd", "0");
            body.putObject("output1").put("stck_shrn_iscd", observedCode);
            var rows = body.putArray("output2");
            for (int i = 0; i < sessions.size(); i++) {
                LocalDate date = sessions.get(i);
                if (date.isBefore(start) || date.isAfter(end) || date.equals(omitted)) continue;
                long close = closes.getOrDefault(i, 250000L);
                long open = i == 0 ? close - 1 : close;
                rows.addObject().put("stck_bsop_date", DATE.format(date)).put("stck_oprc", open)
                    .put("stck_hgpr", close).put("stck_lwpr", open).put("stck_clpr", close).put("acml_vol", 5000);
            }
            if (rows.size() < 100) rows.addObject();
            return new KisApiService.ReadOnlySnapshot("AVAILABLE", AS_OF, body);
        });
    }

    private KisKeywordScreeningService serviceAt(Instant time) {
        return new KisKeywordScreeningService(kis, gateway, universe, Clock.fixed(time, ZoneOffset.UTC));
    }

    private static StockUniverseService.Stock master(String code, String market) {
        return new StockUniverseService.Stock(code, "검증된 종목", market, "", List.of(), false);
    }

    private static List<LocalDate> sessions(int count) {
        List<LocalDate> dates = new ArrayList<>();
        LocalDate day = LAST;
        for (int i = 0; i < count; i++) {
            dates.add(day);
            day = KoreanMarketCalendar.previousTradingDay(day);
        }
        return dates;
    }

    private static KisApiService.SourceBatch<KisApiService.RankedStock> batch(Instant at, KisApiService.RankedStock... stocks) {
        return new KisApiService.SourceBatch<>(List.of(stocks), at, true);
    }

    private static KisApiService.RankedStock stock(String name, String code, String price, String change, String volume) {
        return new KisApiService.RankedStock(name, code, price, change, volume, 100L);
    }
}
