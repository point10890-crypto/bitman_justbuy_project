package com.bitman.justbuy.service;

import com.bitman.justbuy.config.KisProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class KisRankingIntegrityTest {
    private RestTemplate http;
    private KisApiService service;

    @BeforeEach
    void setUp() {
        http = mock(RestTemplate.class);
        service = new KisApiService(new KisProperties("fixture-key", "fixture-secret"), http, new ObjectMapper());
        when(http.exchange(contains("/oauth2/tokenP"), eq(HttpMethod.POST), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("{\"access_token\":\"fixture-token\",\"expires_in\":86400}"));
    }

    @Test
    void gainersUseIndependentOfficialRankingAndItsCodeField() {
        when(http.exchange(contains("/ranking/fluctuation"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[{"hts_kor_isnm":"상승후보","stck_shrn_iscd":"123456",
                "stck_prpr":"12000","prdy_ctrt":"20","acml_vol":"5000"}]}
                """));
        when(http.exchange(contains("/quotations/volume-rank"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[{"hts_kor_isnm":"거래량후보","mksc_shrn_iscd":"005930",
                "stck_prpr":"70000","prdy_ctrt":"1","acml_vol":"1000000"}]}
                """));

        assertThat(service.fetchRealtimeGainersRankingStocks(10)).extracting(KisApiService.RankedStock::code)
            .containsExactly("123456");
        verify(http).exchange(contains("FID_COND_SCR_DIV_CODE=20170"), eq(HttpMethod.GET),
            argThat(entity -> "FHPST01700000".equals(((org.springframework.http.HttpEntity<?>) entity)
                .getHeaders().getFirst("tr_id"))), eq(String.class));
    }

    @Test
    void formattedGainersUseTheSameIndependentCandidateSet() {
        when(http.exchange(contains("/ranking/fluctuation"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[{"hts_kor_isnm":"상승후보","stck_shrn_iscd":"123456",
                "stck_prpr":"12000","prdy_ctrt":"20","acml_vol":"5000"}]}
                """));
        assertThat(service.fetchGainersRanking()).contains("상승후보(123456)");
    }

    @Test
    void providerFailureCannotBeAcceptedAsRankingData() {
        when(http.exchange(contains("volume-rank"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"1","msg_cd":"EGW00201","output":[{"hts_kor_isnm":"오류응답",
                "mksc_shrn_iscd":"005930","stck_prpr":"10000","prdy_ctrt":"1","acml_vol":"5000"}]}
                """));
        assertThat(service.fetchVolumeRankingStocks(10)).isEmpty();
    }

    @Test
    void emptySuccessfulRankingIsDistinctFromUnavailableOrMalformedData() {
        when(http.exchange(contains("volume-rank"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("{\"rt_cd\":\"0\",\"output\":[]}"))
            .thenReturn(ResponseEntity.ok("{\"rt_cd\":\"1\",\"output\":[]}"))
            .thenReturn(ResponseEntity.ok("{\"rt_cd\":\"0\",\"output\":[{}]}"));

        var empty = service.fetchRealtimeVolumeRankingSnapshot(10);
        var failed = service.fetchRealtimeVolumeRankingSnapshot(11);
        var malformed = service.fetchRealtimeVolumeRankingSnapshot(12);

        assertThat(empty.rows()).isEmpty();
        assertThat(empty.complete()).isTrue();
        assertThat(empty.fetchedAt()).isNotNull();
        assertThat(failed.complete()).isFalse();
        assertThat(malformed.complete()).isFalse();
    }

    @Test
    void deadlineAwareRankingsUseTheBoundedClientAndShareExistingCaches() {
        RestTemplate bounded = mock(RestTemplate.class);
        service.configureExtendedClient(bounded);
        when(bounded.exchange(contains("/oauth2/tokenP"), eq(HttpMethod.POST), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("{\"access_token\":\"bounded-fixture-token\"}"));
        when(bounded.exchange(contains("FID_BLNG_CLS_CODE=3"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[{"hts_kor_isnm":"거래대금후보","mksc_shrn_iscd":"005930",
                "stck_prpr":"70000","prdy_ctrt":"5","acml_vol":"1000"}]}
                """));
        when(bounded.exchange(contains("FID_BLNG_CLS_CODE=0"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[{"hts_kor_isnm":"거래량후보","mksc_shrn_iscd":"000660",
                "stck_prpr":"200000","prdy_ctrt":"6","acml_vol":"1000"}]}
                """));
        when(bounded.exchange(contains("/ranking/fluctuation"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[{"hts_kor_isnm":"상승후보","stck_shrn_iscd":"035420",
                "stck_prpr":"200000","prdy_ctrt":"7","acml_vol":"1000"}]}
                """));
        when(bounded.exchange(contains("/foreign-institution-total"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[{"hts_kor_isnm":"삼성E&A","mksc_shrn_iscd":"028050",
                "stck_prpr":"25000","prdy_ctrt":"8","acml_vol":"1000","frgn_ntby_qty":"2500"}]}
                """));

        long deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
        var turnover = service.fetchRealtimeTurnoverRankingSnapshot(30, deadline);
        var volume = service.fetchRealtimeVolumeRankingSnapshot(80, deadline);
        var gainers = service.fetchRealtimeGainersRankingSnapshot(80, deadline);
        var foreign = service.fetchForeignNetBuyRankingSnapshot(40, deadline);
        assertThat(List.of(turnover, volume, gainers, foreign)).allSatisfy(batch -> {
            assertThat(batch.complete()).isTrue();
            assertThat(batch.fetchedAt()).isNotNull();
            assertThat(batch.rows()).hasSize(1);
        }).extracting(batch -> batch.rows().getFirst().code())
            .containsExactly("005930", "000660", "035420", "028050");
        assertThat(service.fetchRealtimeTurnoverRankingSnapshot(30)).isEqualTo(turnover);
        assertThat(service.fetchRealtimeVolumeRankingSnapshot(80)).isEqualTo(volume);
        assertThat(service.fetchRealtimeGainersRankingSnapshot(80)).isEqualTo(gainers);
        assertThat(service.fetchForeignNetBuyRankingSnapshot(40)).isEqualTo(foreign);
        assertThat(service.fetchRealtimeTurnoverRankingSnapshot(30, System.nanoTime() - 1))
            .isEqualTo(KisApiService.SourceBatch.unavailable());
        verify(bounded).exchange(contains("/oauth2/tokenP"), eq(HttpMethod.POST), any(), eq(String.class));
        verify(bounded, times(4)).exchange(anyString(), eq(HttpMethod.GET),
            argThat(entity -> "Bearer bounded-fixture-token".equals(entity.getHeaders().getFirst("authorization"))),
            eq(String.class));
        verifyNoInteractions(http);
    }

    @Test
    void insufficientRankingBudgetMakesNoTokenOrProviderRequest() {
        RestTemplate bounded = mock(RestTemplate.class);
        service.configureExtendedClient(bounded);
        long deadline = System.nanoTime() + Duration.ofSeconds(1).toNanos();

        assertThat(service.fetchRealtimeTurnoverRankingSnapshot(30, deadline)).isEqualTo(KisApiService.SourceBatch.unavailable());
        assertThat(service.fetchForeignNetBuyRankingSnapshot(40, deadline)).isEqualTo(KisApiService.SourceBatch.unavailable());
        verifyNoInteractions(http, bounded);
    }

    @Test
    void aMixedKrxPageKeepsNewEquityCodesAndIgnoresIdentifiedProducts() {
        String items = """
            {"rt_cd":"0","output":[
              {"mksc_shrn_iscd":"0091L0","hts_kor_isnm":"가상전자","stck_prpr":"5300","prdy_ctrt":"4.11","frgn_ntby_qty":"520"},
              {"mksc_shrn_iscd":"0193T0","hts_kor_isnm":"KODEX 테스트","stck_prpr":"10000","prdy_ctrt":"1"},
              {"mksc_shrn_iscd":"Q530107","hts_kor_isnm":"테스트 ETN","stck_prpr":"8000","prdy_ctrt":"2"},
              {"mksc_shrn_iscd":"0227D0","hts_kor_isnm":"테스트스팩","stck_prpr":"2100","prdy_ctrt":"2"}]}
            """;
        when(http.exchange(contains("volume-rank"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok(items));
        when(http.exchange(contains("foreign-institution-total"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok(items));
        for (var batch : List.of(service.fetchRealtimeTurnoverRankingSnapshot(30),
                service.fetchRealtimeVolumeRankingSnapshot(80), service.fetchForeignNetBuyRankingSnapshot(40))) {
            assertThat(batch.complete()).isTrue();
            assertThat(batch.rows()).extracting(KisApiService.RankedStock::code).containsExactly("0091L0");
        }
        assertThat(com.bitman.justbuy.util.StockUniverseFilters.isKoreanSpotEquity("가상전자", "0091L0")).isTrue();
    }

    @Test
    void unidentifiedRowsStillInvalidateTheRanking() {
        when(http.exchange(contains("volume-rank"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[{"hts_kor_isnm":"미확인","mksc_shrn_iscd":"Q530107",
                "stck_prpr":"5000","prdy_ctrt":"1"}]}
                """));
        assertThat(service.fetchRealtimeVolumeRankingSnapshot(80).complete()).isFalse();
    }

    @Test
    void invalidIdentityAndPercentagePriceAreExcludedFromRanks() {
        when(http.exchange(contains("volume-rank"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[{"hts_kor_isnm":"가짜","mksc_shrn_iscd":"ABCDEF",
                "stck_prpr":"10000","prdy_ctrt":"1"},{"hts_kor_isnm":"잘못된가격",
                "mksc_shrn_iscd":"005930","stck_prpr":"+5.21%","prdy_ctrt":"1"}]}
                """));
        assertThat(service.fetchVolumeRankingStocks(10)).isEmpty();
    }

    @Test
    void strongestFlowCandidateIsChosenAfterScanningTheBoundedPool() {
        KisApiService spyService = spy(service);
        var first = new KisApiService.RankedStock("약한후보", "005930", "10000", "1", "5000", 10);
        var stronger = new KisApiService.RankedStock("강한후보", "000660", "10000", "1", "5000", 1000);
        doReturn(new KisApiService.SourceBatch<>(List.of(first, stronger), java.time.Instant.now(), true))
            .when(spyService).fetchForeignNetBuyRankingSnapshot(anyInt(), anyLong());
        doReturn(KisApiService.SourceBatch.unavailable()).when(spyService).fetchRealtimeVolumeRankingSnapshot(anyInt(), anyLong());
        doReturn(KisApiService.SourceBatch.unavailable()).when(spyService).fetchRealtimeGainersRankingSnapshot(anyInt(), anyLong());
        doReturn(new KisApiService.InvestorFlowSnapshot("005930", 10, 10, -20, 3, "쌍끌이"))
            .when(spyService).fetchInvestorFlowSnapshot(eq("005930"), eq(3), any(java.time.LocalDate.class), anyLong());
        doReturn(new KisApiService.InvestorFlowSnapshot("000660", 1000, 1000, -2000, 3, "쌍끌이"))
            .when(spyService).fetchInvestorFlowSnapshot(eq("000660"), eq(3), any(java.time.LocalDate.class), anyLong());
        doReturn(Map.of("currentPrice", "10000", "changeRate", "1%"))
            .when(spyService).fetchCurrentPrice(anyString(), anyLong());

        assertThat(spyService.fetchDoubleNetBuyCandidates(1, 3))
            .extracting(KisApiService.ConditionCandidate::code).containsExactly("000660");
    }

    @Test
    void currentPriceRequiresSuccessfulNumericProviderData() {
        when(http.exchange(contains("inquire-price"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("{\"rt_cd\":\"1\",\"output\":{\"stck_prpr\":\"+5.21%\"}}"));
        assertThat(service.fetchCurrentPrice("005930")).isEmpty();
    }

    @Test
    void fiftyTwoWeekRangeUsesObservedAnnualHighAndLowInsteadOfDailyPriceLimits() {
        when(http.exchange(contains("inquire-price"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":{"stck_prpr":"70000","stck_mxpr":"91000",
                "stck_llam":"49000","w52_hgpr":"98000","w52_lwpr":"42000"}}
                """));

        Map<String, String> quote = service.fetchCurrentPrice("005930");

        assertThat(quote.get("52주최고")).isEqualTo("98000");
        assertThat(quote.get("52주최저")).isEqualTo("42000");
    }

    @Test
    void absentFiftyTwoWeekRangeStaysUnknownDespiteAvailableDailyPriceLimits() {
        when(http.exchange(contains("inquire-price"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":{"stck_prpr":"70000","stck_mxpr":"91000","stck_llam":"49000"}}
                """));

        Map<String, String> quote = service.fetchCurrentPrice("005930");

        assertThat(quote).isNotEmpty();
        assertThat(quote.get("52주최고")).isEmpty();
        assertThat(quote.get("52주최저")).isEmpty();
    }

    @Test
    void missingSuccessMarkerDoesNotVerifyAQuoteOrRanking() {
        when(http.exchange(contains("inquire-price"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("{\"output\":{\"stck_prpr\":\"10000\"}}"));
        when(http.exchange(contains("volume-rank"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"output":[{"hts_kor_isnm":"미검증","mksc_shrn_iscd":"005930","stck_prpr":"10000"}]}
                """));
        assertThat(service.fetchCurrentPrice("005930")).isEmpty();
        assertThat(service.fetchVolumeRankingStocks(10)).isEmpty();
    }

    @Test
    void foreignRankingRejectsProviderErrorsAndTheFormattedPathSharesTheGuard() {
        when(http.exchange(contains("foreign-institution-total"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"1","output":[{"hts_kor_isnm":"오류행","mksc_shrn_iscd":"005930",
                "stck_prpr":"10000","frgn_ntby_qty":"9000"}]}
                """));
        assertThat(service.fetchForeignNetBuyRankingStocks(1)).isEmpty();
        assertThat(service.fetchForeignNetBuyRanking()).isEmpty();
    }

    @Test
    void foreignRankingValidatesRowsAndSortsBeforeLimiting() {
        when(http.exchange(contains("foreign-institution-total"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output":[
                {"hts_kor_isnm":"약한후보","mksc_shrn_iscd":"005930","stck_prpr":"10000","frgn_ntby_qty":"10"},
                {"hts_kor_isnm":"가짜","mksc_shrn_iscd":"ABCDEF","stck_prpr":"10000","frgn_ntby_qty":"9999"},
                {"hts_kor_isnm":"강한후보","mksc_shrn_iscd":"000660","stck_prpr":"12000","frgn_ntby_qty":"1000"},
                {"hts_kor_isnm":"백분율","mksc_shrn_iscd":"123456","stck_prpr":"+5.21%","frgn_ntby_qty":"9999"}]}
                """));
        assertThat(service.fetchForeignNetBuyRankingStocks(1)).extracting(KisApiService.RankedStock::code)
            .containsExactly("000660");
    }

    @Test
    void formattedVolumeRankingAlsoRejectsAnUnsuccessfulResponse() {
        when(http.exchange(contains("volume-rank"), eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("""
                {"rt_cd":"1","output":[{"hts_kor_isnm":"오류거래량","mksc_shrn_iscd":"005930",
                "stck_prpr":"10000","prdy_ctrt":"1","acml_vol":"10000"}]}
                """));
        assertThat(service.fetchVolumeRanking()).isEmpty();
    }
}
