package com.bitman.justbuy.service;

import com.bitman.justbuy.config.KisProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Captor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.RestTemplate;

import java.nio.charset.StandardCharsets;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeast;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** KIS 조회 시 인증 오류, 일시 장애, 요청 오류별 재시도와 토큰 재발급 횟수를 검증한다. */
@ExtendWith(MockitoExtension.class)
class KisApiRetryTest {

    private static final String TOKEN = "/oauth2/tokenP";
    private static final String RANKING = "/quotations/volume-rank";
    private static final String PRICE = "/quotations/inquire-price";
    // Long.MAX_VALUE selects the unbounded client. Keep ample budget without timing assertions.
    private static final long BOUNDED_DEADLINE = Long.MAX_VALUE / 2;
    private static final String RANKING_OK = """
        {"rt_cd":"0","output":[{"hts_kor_isnm":"삼성전자","mksc_shrn_iscd":"005930",
        "stck_prpr":"70000","prdy_ctrt":"1.23","acml_vol":"1000000"}]}
        """;

    @Mock RestTemplate restTemplate;
    @Captor ArgumentCaptor<HttpEntity<?>> requests;
    KisProperties props;
    ObjectMapper mapper = new ObjectMapper();
    KisApiService service;

    @BeforeEach
    void setUp() {
        props = new KisProperties("test-app-key", "test-app-secret");
        service = new KisApiService(props, restTemplate, mapper);

        service.configureExtendedClient(restTemplate);
        org.mockito.Mockito.lenient().doReturn(tokenResponse("initial"), tokenResponse("renewed"))
            .when(restTemplate).exchange(contains(TOKEN), eq(HttpMethod.POST), any(), eq(String.class));
    }

    private static ResponseEntity<String> tokenResponse(String token) {
        return ResponseEntity.ok("""
            {"access_token":"%s","token_type":"Bearer","expires_in":86400}
            """.formatted(token));
    }

    private static HttpServerErrorException serverError(HttpStatus status, String code) {
        String body = """
            {"rt_cd":"1","msg_cd":"%s"}
            """.formatted(code);
        return HttpServerErrorException.create(status, status.getReasonPhrase(), HttpHeaders.EMPTY,
            body.getBytes(StandardCharsets.UTF_8), StandardCharsets.UTF_8);
    }

    private void assertGetHeaders(String endpoint, String... expected) {
        verify(restTemplate, times(expected.length))
            .exchange(contains(endpoint), eq(HttpMethod.GET), requests.capture(), eq(String.class));
        assertThat(requests.getAllValues())
            .extracting(request -> request.getHeaders().getFirst(HttpHeaders.AUTHORIZATION))
            .containsExactly(expected);
    }

    private void assertTokenRequests(int count) {
        verify(restTemplate, times(count))
            .exchange(contains(TOKEN), eq(HttpMethod.POST), any(), eq(String.class));
    }

    @ParameterizedTest
    @ValueSource(longs = {Long.MAX_VALUE, BOUNDED_DEADLINE})
    void rankingRenewsExpiredTokenOnceAndRebuildsAuthorizationHeader(long deadline) {
        doThrow(serverError(HttpStatus.INTERNAL_SERVER_ERROR, "EGW00123"))
            .doReturn(ResponseEntity.ok(RANKING_OK))
            .when(restTemplate).exchange(contains(RANKING), eq(HttpMethod.GET), any(), eq(String.class));

        var result = service.fetchRealtimeVolumeRankingSnapshot(10, deadline);

        assertThat(result.complete()).isTrue();
        assertThat(result.rows()).extracting(KisApiService.RankedStock::code).containsExactly("005930");
        assertGetHeaders(RANKING, "Bearer initial", "Bearer renewed");
        assertTokenRequests(2);
    }

    @Test
    void boundedPriceRenewsInvalidTokenReportedInsideHttpSuccess() {
        doReturn(ResponseEntity.ok("""
            {"rt_cd":"1","msg_cd":"EGW00121"}
            """), ResponseEntity.ok("""
            {"rt_cd":"0","output":{"stck_prpr":"70000"}}
            """))
            .when(restTemplate).exchange(contains(PRICE), eq(HttpMethod.GET), any(), eq(String.class));

        assertThat(service.fetchCurrentPrice("005930", BOUNDED_DEADLINE)).containsEntry("현재가", "70000");
        assertGetHeaders(PRICE, "Bearer initial", "Bearer renewed");
        assertTokenRequests(2);
    }

    @ParameterizedTest
    @EnumSource(value = HttpStatus.class, names = {"SERVICE_UNAVAILABLE", "INTERNAL_SERVER_ERROR"})
    void rankingRetriesTransientFailureOnceWithoutRenewingToken(HttpStatus status) {
        String code = status == HttpStatus.SERVICE_UNAVAILABLE ? "" : "EGW00201";
        doThrow(serverError(status, code))
            .doReturn(ResponseEntity.ok(RANKING_OK))
            .when(restTemplate).exchange(contains(RANKING), eq(HttpMethod.GET), any(), eq(String.class));

        var result = service.fetchRealtimeVolumeRankingSnapshot(10, BOUNDED_DEADLINE);

        assertThat(result.complete()).isTrue();
        assertThat(result.rows()).extracting(KisApiService.RankedStock::code).containsExactly("005930");
        assertGetHeaders(RANKING, "Bearer initial", "Bearer initial");
        assertTokenRequests(1);
    }

    @Test
    void rankingDoesNotRetryBadRequest() {
        doThrow(new HttpClientErrorException(HttpStatus.BAD_REQUEST))
            .when(restTemplate).exchange(contains(RANKING), eq(HttpMethod.GET), any(), eq(String.class));

        var result = service.fetchRealtimeVolumeRankingSnapshot(10, BOUNDED_DEADLINE);

        assertThat(result.complete()).isFalse();
        assertThat(result.rows()).isEmpty();
        assertGetHeaders(RANKING, "Bearer initial");
        assertTokenRequests(1);
    }

    @Test
    void boundedPriceDoesNotRetryParameterErrorReportedInsideHttpSuccess() {
        doReturn(ResponseEntity.ok("""
            {"rt_cd":"1","msg_cd":"BAD_PARAM","msg1":"Invalid parameter"}
            """))
            .when(restTemplate).exchange(contains(PRICE), eq(HttpMethod.GET), any(), eq(String.class));

        assertThat(service.fetchCurrentPrice("005930", BOUNDED_DEADLINE)).isEmpty();
        assertGetHeaders(PRICE, "Bearer initial");
        assertTokenRequests(1);
    }

    @Test
    void repeatedExpiryStopsAfterOneRefreshAndSuppressesRefreshStormAcrossStocks() {
        doThrow(serverError(HttpStatus.INTERNAL_SERVER_ERROR, "EGW00123"))
            .when(restTemplate).exchange(contains(PRICE), eq(HttpMethod.GET), any(), eq(String.class));

        assertThat(service.fetchCurrentPrice("005930", BOUNDED_DEADLINE)).isEmpty();
        assertGetHeaders(PRICE, "Bearer initial", "Bearer renewed");
        assertTokenRequests(2);

        assertThat(service.fetchCurrentPrice("000660", BOUNDED_DEADLINE)).isEmpty();
        assertTokenRequests(2);
    }

    @Test void turnoverRankingRequestsMoneyOrderInsteadOfReusingVolumeCache() {
        when(restTemplate.exchange(contains("/uapi/domestic-stock/v1/quotations/volume-rank"),
            eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok("{\"rt_cd\":\"0\",\"output\":[{\"hts_kor_isnm\":\"삼성SDI\",\"mksc_shrn_iscd\":\"006400\",\"stck_prpr\":\"100000\",\"prdy_ctrt\":\"6.43\",\"acml_vol\":\"500000\"}]}"));
        assertThat(service.fetchRealtimeTurnoverRankingStocks(30)).hasSize(1);
        verify(restTemplate).exchange(contains("FID_BLNG_CLS_CODE=3"),eq(HttpMethod.GET),any(),eq(String.class));
    }
    @Test
    void fetchCurrentPrice_retriesOnRateLimit() {
        String rateLimitBody =
            "{\"rt_cd\":\"1\",\"msg_cd\":\"EGW00201\",\"msg1\":\"초당 거래건수를 초과하였습니다.\"}";
        String successBody =
            "{\"rt_cd\":\"0\",\"output\":{\"stck_prpr\":\"70000\",\"prdy_vrss\":\"100\",\"prdy_ctrt\":\"0.14\","
            + "\"acml_vol\":\"1000\",\"acml_tr_pbmn\":\"70000000\",\"stck_oprc\":\"69900\","
            + "\"stck_hgpr\":\"70100\",\"stck_lwpr\":\"69800\",\"stck_mxpr\":\"80000\","
            + "\"stck_llam\":\"50000\",\"per\":\"15\",\"pbr\":\"1.2\",\"hts_avls\":\"100000\"}}";

        // 현재가 엔드포인트: 1차 rate-limit, 2차 성공
        when(restTemplate.exchange(contains("/uapi/domestic-stock/v1/quotations/inquire-price"),
                eq(HttpMethod.GET), any(), eq(String.class)))
            .thenThrow(HttpServerErrorException.create(
                HttpStatus.INTERNAL_SERVER_ERROR,
                "Internal Server Error",
                org.springframework.http.HttpHeaders.EMPTY,
                rateLimitBody.getBytes(),
                null))
            .thenReturn(ResponseEntity.ok(successBody));

        Map<String, String> result = service.fetchCurrentPrice("005930");

        // 일시적인 요청 한도 초과 후 정상 응답을 반환한다.
        assertThat(result).isNotEmpty();
        assertThat(result.get("현재가")).isEqualTo("70000");

        // 현재가 엔드포인트가 최소 2번 호출됐는지 (1차 실패 → 2차 재시도)
        verify(restTemplate, atLeast(2))
            .exchange(contains("/uapi/domestic-stock/v1/quotations/inquire-price"),
                eq(HttpMethod.GET), any(), eq(String.class));
    }

    @Test
    void fetchRealtimeVolumeRanking_usesDomesticStockMarketCode() {
        String rankingBody =
            "{\"rt_cd\":\"0\",\"output\":[{\"hts_kor_isnm\":\"삼성전자\",\"mksc_shrn_iscd\":\"005930\","
            + "\"stck_prpr\":\"70000\",\"prdy_ctrt\":\"1.23\",\"acml_vol\":\"1000000\"}]}";
        when(restTemplate.exchange(contains("/uapi/domestic-stock/v1/quotations/volume-rank"),
                eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok(rankingBody));

        var result = service.fetchRealtimeVolumeRankingStocks(10);

        assertThat(result).hasSize(1);
        assertThat(result.get(0).code()).isEqualTo("005930");
        verify(restTemplate, times(1))
            .exchange(contains("FID_COND_MRKT_DIV_CODE=J"),
                eq(HttpMethod.GET), any(), eq(String.class));
    }

    @Test
    void fetchForeignNetBuyRankingStocks_usesForeignInstitutionTotalEndpoint() {
        String rankingBody =
            "{\"rt_cd\":\"0\",\"output\":[{\"hts_kor_isnm\":\"삼성전자\",\"mksc_shrn_iscd\":\"005930\","
            + "\"stck_prpr\":\"70000\",\"prdy_ctrt\":\"1.23\",\"acml_vol\":\"1000000\","
            + "\"frgn_ntby_qty\":\"12345\",\"orgn_ntby_qty\":\"6789\"}]}";
        when(restTemplate.exchange(contains("/uapi/domestic-stock/v1/quotations/foreign-institution-total"),
                eq(HttpMethod.GET), any(), eq(String.class)))
            .thenReturn(ResponseEntity.ok(rankingBody));

        var result = service.fetchForeignNetBuyRankingStocks(10);

        assertThat(result).hasSize(1);
        assertThat(result.get(0).foreignNetBuy()).isEqualTo(12345L);
        verify(restTemplate, times(1))
            .exchange(contains("FID_COND_SCR_DIV_CODE=16449"),
                eq(HttpMethod.GET), any(), eq(String.class));
    }
    @Test
    void absoluteExpiryOfAReusedTokenOverridesFullDayRelativeTtl() throws Exception {
        var now = java.time.Instant.parse("2026-12-15T10:46:16Z");
        var token = mapper.readTree("""
            {"expires_in":86400,"access_token_token_expired":"2026-12-16 14:27:55"}
            """);
        assertThat(KisApiService.refreshAt(token, now)).isEqualTo(java.time.Instant.parse("2026-12-16T05:22:55Z"));
        assertThat(KisApiService.refreshAt(token, now.plusSeconds(86400))).isBefore(now.plusSeconds(86400));
        assertThat(KisApiService.refreshAt(mapper.readTree("{\"expires_in\":100}"), now)).isEqualTo(now.plusSeconds(90));
    }

    @Test
    void boundedRankingNeverStartsWithLessThanTheClientReserve() {
        // This test intentionally performs no network or token call.
        var isolated = org.mockito.Mockito.mock(RestTemplate.class);
        var client = new KisApiService(props, isolated, mapper);
        client.configureExtendedClient(isolated);
        var result = client.fetchRealtimeVolumeRankingSnapshot(10, System.nanoTime() + 1_000_000_000L);
        assertThat(result.fetchedAt()).isNull();
        assertThat(result.complete()).isFalse();
        org.mockito.Mockito.verifyNoInteractions(isolated);
    }

    @Test
    void minuteDataCanRecoverWithoutWeakeningTheReadOnlyContract() {
        var path = "/uapi/domestic-stock/v1/quotations/inquire-time-itemchartprice";
        doThrow(serverError(HttpStatus.INTERNAL_SERVER_ERROR, "EGW00123"))
            .doReturn(ResponseEntity.ok("""
                {"rt_cd":"0","output2":[{"stck_cntg_hour":"144500"}]}
                """))
            .when(restTemplate).exchange(contains(path), eq(HttpMethod.GET), any(), eq(String.class));
        var result = service.fetchVerifiedReadOnly(path, "FHKST03010200", Map.of("FID_INPUT_ISCD","005930"), BOUNDED_DEADLINE);
        assertThat(result.status()).isEqualTo("AVAILABLE");
        assertThat(result.body().path("output2").size()).isEqualTo(1);
        assertGetHeaders(path, "Bearer initial", "Bearer renewed");
        assertTokenRequests(2);
    }

    @Test
    void aLocalThrottleTimeoutDoesNotDisableOtherScans() {
        doThrow(new IllegalStateException("KIS request budget exceeded"))
            .doReturn(tokenResponse("available"))
            .when(restTemplate).exchange(contains(TOKEN), eq(HttpMethod.POST), any(), eq(String.class));
        doReturn(ResponseEntity.ok(RANKING_OK))
            .when(restTemplate).exchange(contains(RANKING), eq(HttpMethod.GET), any(), eq(String.class));
        assertThat(service.fetchRealtimeVolumeRankingSnapshot(10, BOUNDED_DEADLINE).complete()).isFalse();
        assertThat(service.fetchRealtimeVolumeRankingSnapshot(10, BOUNDED_DEADLINE).complete()).isTrue();
        assertGetHeaders(RANKING, "Bearer available");
        assertTokenRequests(2);
    }
}
