package com.bitman.justbuy.service;

import com.bitman.justbuy.config.KisProperties;
import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.RestTemplate;

import java.time.Clock;
import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class KisInvestorFlowIntegrityTest {
    RestTemplate http;
    KisApiService service;
    ObjectMapper mapper = new ObjectMapper().findAndRegisterModules()
        .disable(com.fasterxml.jackson.databind.SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
    LocalDate today = LocalDate.now(ZoneId.of("Asia/Seoul"));
    LocalDate tradeDay = latestTradingDay(today);
    LocalDate previous = KoreanMarketCalendar.previousTradingDay(tradeDay);
    LocalDate third = KoreanMarketCalendar.previousTradingDay(previous);

    private static LocalDate latestTradingDay(LocalDate day) {
        while (!KoreanMarketCalendar.isTradingDay(day)) day = day.minusDays(1);
        return day;
    }

    @BeforeEach void setup() {
        http = mock(RestTemplate.class);
        service = new KisApiService(new KisProperties("fixture-key", "fixture-secret"), http, mapper);
        service.configureExtendedClient(http);
        when(http.exchange(contains("/oauth2/tokenP"), eq(HttpMethod.POST), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("{\"access_token\":\"fixture-token\",\"expires_in\":86400}"));
    }

    String row(LocalDate date, String foreign, String institution, String individual) {
        return "{\"stck_bsop_date\":\"" + date.toString().replace("-", "") + "\",\"frgn_ntby_qty\":\""
            + foreign + "\",\"orgn_ntby_qty\":\"" + institution + "\",\"prsn_ntby_qty\":\"" + individual + "\"}";
    }

    void response(String prefix, String rows) {
        when(http.exchange(contains("/inquire-investor"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("{" + prefix + "\"output\":[" + rows + "]}"));
    }

    @Test void providerErrorWithPlausibleRowsCannotVerifyFlow() {
        response("\"rt_cd\":\"1\",", row(tradeDay, "100", "200", "-300"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1)).isNull();
    }

    @Test void absentSuccessMarkerCannotVerifyFlow() {
        response("", row(tradeDay, "100", "200", "-300"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1)).isNull();
    }

    @Test void fewerObservedDaysThanRequestedCannotPretendToBeThreeDayFlow() {
        response("\"rt_cd\":\"0\",", row(tradeDay, "100", "200", "-300"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 3)).isNull();
    }

    @Test void duplicatedDaysAreNotCountedTwice() {
        response("\"rt_cd\":\"0\",", row(tradeDay, "100", "200", "-300") + "," + row(tradeDay, "100", "200", "-300"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 2)).isNull();
    }

    @Test void futureAndInvalidDatesCannotBecomeSupplyEvidence() {
        response("\"rt_cd\":\"0\",", row(today.plusDays(1), "100", "200", "-300"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1)).isNull();
        response("\"rt_cd\":\"0\",", row(tradeDay, "100", "200", "-300").replace(tradeDay.toString().replace("-", ""), "20260230"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1)).isNull();
    }

    @Test void missingQuantityCannotBeSubstitutedWithZero() {
        response("\"rt_cd\":\"0\",", row(tradeDay, "100", "200", "-300").replace("\"orgn_ntby_qty\":\"200\",", ""));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1)).isNull();
    }

    @Test void fractionalOrOverflowQuantitiesCannotBecomeEvidence() {
        response("\"rt_cd\":\"0\",", row(tradeDay, "100.5", "200", "-300"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1)).isNull();
        response("\"rt_cd\":\"0\",", row(tradeDay, "9223372036854775808", "200", "-300"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1)).isNull();
    }

    @Test void latestActualDaysAreSortedBeforeSummingAndProvenanceIsPreserved() {
        response("\"rt_cd\":\"0\",", row(third, "900", "900", "-1800") + ","
            + row(tradeDay, "10", "20", "-30") + "," + row(previous, "30", "40", "-70"));
        var result = service.fetchInvestorFlowSnapshot("005930", 2);
        assertThat(result.foreignNet()).isEqualTo(40);
        assertThat(result.institutionNet()).isEqualTo(60);
        var tree = mapper.valueToTree(result);
        assertThat(tree.path("fromDate").asText()).isEqualTo(previous.toString());
        assertThat(tree.path("toDate").asText()).isEqualTo(tradeDay.toString());
        assertThat(Instant.parse(tree.path("fetchedAt").asText())).isBeforeOrEqualTo(Instant.now());
        assertThat(mapper.valueToTree(service.fetchInvestorFlowSnapshot("005930", 2)).path("fetchedAt"))
            .isEqualTo(tree.path("fetchedAt"));
        verify(http, times(1)).exchange(contains("/inquire-investor"), eq(HttpMethod.GET), any(), eq(String.class));
    }

    @Test void exactFlowIgnoresNewerIncompleteSessionAndRequiresConsecutiveSignedRows() {
        response("\"rt_cd\":\"0\",", row(tradeDay, "", "", "") + ","
            + row(previous, "+40", "-5", "-35") + "," + row(third, "-10", "+25", "-15"));
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);

        var flow = service.fetchInvestorFlowSnapshot("005930", 2, previous, deadline);

        assertThat(flow).isNotNull();
        assertThat(flow.fromDate()).isEqualTo(third.toString());
        assertThat(flow.toDate()).isEqualTo(previous.toString());
        assertThat(flow.foreignNet()).isEqualTo(30);
        assertThat(flow.institutionNet()).isEqualTo(20);
        assertThat(flow.doubleBuy()).isTrue();
        assertThat(service.fetchInvestorFlowSnapshot("005930", 2)).isNull();
    }

    @Test void doubleBuyScanUsesFiveCompletedSessionsDespiteAnEmptyIntradayRow() {
        Instant asOf = tradeDay.atTime(14, 38).atZone(ZoneId.of("Asia/Seoul")).toInstant();
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        var scanner = spy(service);
        var stock = new KisApiService.RankedStock("가상전자", "005930", "10000", "1", "5000", 10);
        doReturn(new KisApiService.SourceBatch<>(List.of(stock), asOf, true))
            .when(scanner).fetchForeignNetBuyRankingSnapshot(anyInt(), eq(deadline));
        doReturn(KisApiService.SourceBatch.unavailable()).when(scanner).fetchRealtimeVolumeRankingSnapshot(anyInt(), eq(deadline));
        doReturn(KisApiService.SourceBatch.unavailable()).when(scanner).fetchRealtimeGainersRankingSnapshot(anyInt(), eq(deadline));
        StringBuilder rows = new StringBuilder(row(tradeDay, "", "", ""));
        LocalDate date = previous;
        for (int i = 0; i < 5; i++) {
            rows.append(',').append(row(date, "+40", "20", "-60"));
            date = KoreanMarketCalendar.previousTradingDay(date);
        }
        rows.append(',').append(row(date, "", "", ""));
        response("\"rt_cd\":\"0\",", rows.toString());
        when(http.exchange(contains("/inquire-price"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":{"stck_prpr":"10700","prdy_ctrt":"7"}}
                """));

        var candidates = scanner.fetchDoubleNetBuyCandidates(20, 5, asOf, deadline);

        assertThat(candidates).hasSize(1);
        assertThat(candidates.getFirst().foreignNet()).isEqualTo(200);
        assertThat(candidates.getFirst().institutionNet()).isEqualTo(100);
        assertThat(candidates.getFirst().currentPrice()).isEqualTo("10700");
        verify(scanner).fetchInvestorFlowSnapshot("005930", 5, previous, deadline);
        verify(scanner).fetchCurrentPrice("005930", deadline);
        verify(scanner, never()).fetchInvestorFlowSnapshot(anyString(), anyInt());
    }

    @Test void expiredDoubleBuyBudgetStartsNoRequest() {
        long expired = System.nanoTime() - 1;
        assertThat(service.fetchDoubleNetBuyCandidates(20, 5, Instant.now(), expired)).isEmpty();
        assertThat(service.fetchCurrentPrice("005930", expired)).isEmpty();
        verifyNoInteractions(http);
    }

    @Test void exactFlowCannotReplaceMissingTradingDateWithOlderObservation() {
        LocalDate fourth = KoreanMarketCalendar.previousTradingDay(third);
        response("\"rt_cd\":\"0\",", row(tradeDay, "100", "200", "-300") + ","
            + row(previous, "200", "100", "-300") + "," + row(fourth, "900", "900", "-1800"));
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);

        assertThat(service.fetchInvestorFlowSnapshot("005930", 2, previous, deadline)).isNull();
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1, third, deadline)).isNull();
    }

    @Test void differentEndDatesAndLegacyReadsCannotShareTheirCachedResult() {
        response("\"rt_cd\":\"0\",", row(tradeDay, "300", "600", "-900") + ","
            + row(previous, "20", "30", "-50") + "," + row(third, "10", "20", "-30"));
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);

        assertThat(service.fetchInvestorFlowSnapshot("005930", 1).foreignNet()).isEqualTo(300);
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1, previous, deadline).foreignNet()).isEqualTo(20);
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1, third, deadline).foreignNet()).isEqualTo(10);
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1, previous, deadline).foreignNet()).isEqualTo(20);
        verify(http, times(3)).exchange(contains("/inquire-investor"), eq(HttpMethod.GET), any(), eq(String.class));
    }

    @Test void completedInvestorDateUsesKoreaTimeAndMarketCalendar() {
        assertThat(KisApiService.latestCompletedInvestorFlowDate(Instant.parse("2026-10-12T06:59:59Z")))
            .isEqualTo("2026-10-08");
        assertThat(KisApiService.latestCompletedInvestorFlowDate(Instant.parse("2026-10-12T07:00:00Z")))
            .isEqualTo("2026-10-12");
        assertThat(KisApiService.latestCompletedInvestorFlowDate(Instant.parse("2026-10-10T08:00:00Z")))
            .isEqualTo("2026-10-08");
    }

    @Test void keywordDataAcceptsOnlyFreshRequestedCompletedWindowFromKis() {
        Instant now = Instant.parse("2026-10-12T07:00:00Z");
        LocalDate expectedEnd = LocalDate.parse("2026-10-12");
        var kis = mock(KisApiService.class);
        var data = new KeywordSearchDataService(http, mapper, kis, Clock.fixed(now, ZoneId.of("UTC")));
        when(kis.isAvailable()).thenReturn(true);
        when(kis.fetchInvestorFlowSnapshot(eq("005930"), eq(2), eq(expectedEnd), anyLong()))
            .thenReturn(new KisApiService.InvestorFlowSnapshot("005930", 100, 200, -300, 2, "", "2026-10-08", "2026-10-12", now));
        when(kis.fetchInvestorFlowSnapshot(eq("000660"), eq(2), eq(expectedEnd), anyLong()))
            .thenReturn(new KisApiService.InvestorFlowSnapshot("000660", 100, 200, -300, 2, "", "2026-10-08", "2026-10-12", now.minusSeconds(181)));
        when(kis.fetchInvestorFlowSnapshot(eq("035420"), eq(2), eq(expectedEnd), anyLong()))
            .thenReturn(new KisApiService.InvestorFlowSnapshot("035420", 100, 200, -300, 2, "", "2026-10-07", "2026-10-12", now));

        assertThat(data.flows(List.of("005930", "000660", "035420"), 2, expectedEnd)).containsOnlyKeys("005930");
        verify(kis, never()).fetchInvestorFlowSnapshot(anyString(), anyInt(), anyLong());
    }

    @Test void sumOverflowFailsClosed() {
        response("\"rt_cd\":\"0\",", row(tradeDay, "9223372036854775807", "1", "-1") + "," + row(previous, "1", "1", "-1"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 2)).isNull();
    }

    @Test void invalidCodesAndUnboundedDaysNeverCallProvider() {
        assertThat(service.fetchInvestorFlowSnapshot("bad/code", 1)).isNull();
        assertThat(service.fetchInvestorFlowSnapshot("005930", 0)).isNull();
        assertThat(service.fetchInvestorFlowSnapshot("005930", 31)).isNull();
        verifyNoInteractions(http);
    }

    @Test void weekendRowsCannotBeClaimedAsObservedTradingDays() {
        LocalDate saturday = today;
        while (saturday.getDayOfWeek() != DayOfWeek.SATURDAY) saturday = saturday.minusDays(1);
        response("\"rt_cd\":\"0\",", row(saturday, "100", "200", "-300"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1)).isNull();
    }

    @Test void registeredExchangeHolidayCannotBeClaimedAsAnObservedTradingDay() {
        LocalDate holiday = LocalDate.of(2025, 1, 1);
        assertThat(KoreanMarketCalendar.isTradingDay(holiday)).isFalse();
        response("\"rt_cd\":\"0\",", row(holiday, "100", "200", "-300"));
        assertThat(service.fetchInvestorFlowSnapshot("005930", 1)).isNull();
    }
}
