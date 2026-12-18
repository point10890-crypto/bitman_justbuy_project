package com.bitman.justbuy.service;

import com.bitman.justbuy.util.StockUniverseFilters;

import com.bitman.justbuy.config.KisProperties;
import com.bitman.justbuy.config.KisExtendedEvidenceConfig;
import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.*;
import org.springframework.stereotype.Service;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.web.client.RestTemplate;

import org.springframework.scheduling.annotation.Scheduled;

import java.text.NumberFormat;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

/**
 * KIS (한국투자증권) OpenAPI 서비스.
 * 실시간 시세, 외국인/기관 수급 데이터를 조회하여 AI 분석에 실제 시장 데이터를 제공.
 */
@Service
public class KisApiService {

    private static final Logger log = LoggerFactory.getLogger(KisApiService.class);
    private static final String KIS_BASE = "https://openapi.koreainvestment.com:9443";
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final List<String> DEFAULT_CONDITION_SEED_CODES = List.of(
        "005930", "000660", "373220", "207940", "005380",
        "000270", "068270", "005490", "105560", "055550",
        "035420", "035720", "051910", "006400", "012330",
        "329180", "012450", "096770", "028260", "015760",
        "259960", "352820", "017670", "032830", "000810",
        "323410", "034020", "138040", "402340", "066570",
        "030200", "009540", "042660", "316140", "086790"
    );
    private static final Map<String, String> DEFAULT_CONDITION_SEED_NAMES = Map.ofEntries(
        Map.entry("005930", "삼성전자"),
        Map.entry("000660", "SK하이닉스"),
        Map.entry("373220", "LG에너지솔루션"),
        Map.entry("207940", "삼성바이오로직스"),
        Map.entry("005380", "현대차"),
        Map.entry("000270", "기아"),
        Map.entry("068270", "셀트리온"),
        Map.entry("005490", "POSCO홀딩스"),
        Map.entry("105560", "KB금융"),
        Map.entry("055550", "신한지주"),
        Map.entry("035420", "NAVER"),
        Map.entry("035720", "카카오"),
        Map.entry("051910", "LG화학"),
        Map.entry("006400", "삼성SDI"),
        Map.entry("012330", "현대모비스"),
        Map.entry("329180", "HD현대중공업"),
        Map.entry("012450", "한화에어로스페이스"),
        Map.entry("096770", "SK이노베이션"),
        Map.entry("028260", "삼성물산"),
        Map.entry("015760", "한국전력"),
        Map.entry("259960", "크래프톤"),
        Map.entry("352820", "하이브"),
        Map.entry("017670", "SK텔레콤"),
        Map.entry("032830", "삼성생명"),
        Map.entry("000810", "삼성화재"),
        Map.entry("323410", "카카오뱅크"),
        Map.entry("034020", "두산에너빌리티"),
        Map.entry("138040", "메리츠금융지주"),
        Map.entry("402340", "SK스퀘어"),
        Map.entry("066570", "LG전자"),
        Map.entry("030200", "KT"),
        Map.entry("009540", "HD한국조선해양"),
        Map.entry("042660", "한화오션"),
        Map.entry("316140", "우리금융지주"),
        Map.entry("086790", "하나금융지주")
    );

    private final KisProperties kisProperties;
    private final RestTemplate restTemplate;
    private final ObjectMapper objectMapper;
    private RestTemplate extendedRestTemplate = KisExtendedEvidenceConfig.newClient();
    private final ReentrantLock tokenRefreshLock = new ReentrantLock();

    // 토큰 캐시
    private Instant nextRejectionRefresh = Instant.EPOCH; // under tokenRefreshLock
    private volatile String accessToken;
    private volatile Instant tokenExpiry = Instant.EPOCH;
    private volatile Instant tokenErrorCooldown = Instant.EPOCH; // 토큰 실패 시 2분 쿨다운

    // 데이터 캐시 (10분 TTL)
    private record CachedEntry(String data, Instant expiry) {
        boolean isValid() { return Instant.now().isBefore(expiry); }
    }
    private final ConcurrentHashMap<String, CachedEntry> cache = new ConcurrentHashMap<>();

    public record SourceBatch<T>(List<T> rows, Instant fetchedAt, boolean complete) {
        public SourceBatch { rows = List.copyOf(rows); }

        static <T> SourceBatch<T> unavailable() { return new SourceBatch<>(List.of(), null, false); }
    }

    public record RankedStock(
        String name,
        String code,
        String currentPrice,
        String changeRate,
        String volume,
        long foreignNetBuy
    ) {}

    public record InvestorFlowSnapshot(
        String code,
        long foreignNet,
        long institutionNet,
        long individualNet,
        int days,
        String verdict,
        String fromDate,
        String toDate,
        Instant fetchedAt
    ) {
        public InvestorFlowSnapshot(String code, long foreignNet, long institutionNet, long individualNet, int days, String verdict) {
            this(code, foreignNet, institutionNet, individualNet, days, verdict, null, null, null);
        }
        public boolean doubleBuy() {
            return foreignNet > 0 && institutionNet > 0;
        }
    }

    public record ConditionCandidate(
        String name,
        String code,
        String currentPrice,
        String changeRate,
        long foreignNet,
        long institutionNet,
        long individualNet,
        long totalSmartNet,
        String source,
        String reason
    ) {}

    public record ExtendedSnapshot(String status, String stockCode, Instant fetchedAt, JsonNode rows) {}

    public record ReadOnlySnapshot(String status, Instant fetchedAt, JsonNode body) {}
    private static final String QPATH="/uapi/domestic-stock/v1/quotations/";
    private static final String FPATH="/uapi/domestic-stock/v1/finance/";
    private static final Map<String,String> EXPANSION_READS=Map.ofEntries(
        Map.entry(QPATH+"psearch-title","HHKST03900300"), Map.entry(QPATH+"psearch-result","HHKST03900400"),
        Map.entry(QPATH+"intstock-multprice","FHKST11300006"), Map.entry(QPATH+"inquire-price","FHKST01010100"),
        Map.entry(QPATH+"inquire-ccnl","FHKST01010300"),
        Map.entry(QPATH+"volume-rank","FHPST01710000"),
        Map.entry("/uapi/domestic-stock/v1/ranking/fluctuation","FHPST01700000"),
        Map.entry(QPATH+"inquire-daily-itemchartprice","FHKST03010100"),
        Map.entry(FPATH+"financial-ratio","FHKST66430300"), Map.entry(FPATH+"growth-ratio","FHKST66430800"),
        Map.entry(FPATH+"stability-ratio","FHKST66430600"),
        Map.entry(FPATH+"income-statement","FHKST66430200"), Map.entry(FPATH+"balance-sheet","FHKST66430100"),
        Map.entry("/uapi/domestic-stock/v1/ranking/near-new-highlow","FHPST01870000"),
        Map.entry(QPATH+"investor-trade-by-stock-daily","FHPTJ04160001"),
        Map.entry(QPATH+"program-trade-by-stock-daily","FHPPG04650201"),
        Map.entry(QPATH+"inquire-index-category-price","FHPUP02140000"),
        Map.entry(QPATH+"daily-credit-balance","FHPST04760000"), Map.entry(QPATH+"chk-holiday","CTCA0903R"),
        Map.entry(QPATH+"inquire-time-dailychartprice","FHKST03010230"),
        Map.entry(QPATH+"investor-trend-estimate","HHPTJ04160200"),
        Map.entry(QPATH+"daily-short-sale","FHPST04830000"), Map.entry(QPATH+"daily-loan-trans","HHPST074500C0"),
        Map.entry(QPATH+"inquire-time-itemchartprice","FHKST03010200"),
        Map.entry(QPATH+"program-trade-by-stock","FHPPG04650101"));
    private volatile String wsApproval;
    private volatile Instant wsApprovalExpiry=Instant.EPOCH;

    /** Closed allowlist: shared authentication never exposes a trading endpoint. */
    public ReadOnlySnapshot fetchVerifiedReadOnly(String path,String trId,Map<String,String> params,long deadline) {
        if (path==null || !Objects.equals(EXPANSION_READS.get(path),trId) || trId==null)
            return readOnlyEmpty("BLOCKED_ENDPOINT");
        if (params==null || params.size()>80 || params.entrySet().stream().anyMatch(e -> e.getKey()==null
            || !e.getKey().matches("[A-Za-z0-9_]{1,40}") || e.getValue()==null || e.getValue().length()>100))
            return readOnlyEmpty("INVALID_INPUT");
        if (!isAvailable()) return readOnlyEmpty("NOT_CONFIGURED");
        if (Thread.currentThread().isInterrupted()) return readOnlyEmpty("CANCELLED");
        if (KisRestThrottle.remaining(deadline)<=TimeUnit.SECONDS.toNanos(2)) return readOnlyEmpty("BUDGET_EXCEEDED");
        try {
            String token=getAccessToken(extendedRestTemplate,deadline);
            if (token==null) return readOnlyEmpty("TOKEN_UNAVAILABLE");
            if (KisRestThrottle.remaining(deadline)<=TimeUnit.SECONDS.toNanos(2)) return readOnlyEmpty("BUDGET_EXCEEDED");
            var uri=org.springframework.web.util.UriComponentsBuilder.fromUriString(KIS_BASE+path);
            params.forEach(uri::queryParam);
            JsonNode body = marketRead(uri.build().encode().toUriString(), trId, deadline, extendedRestTemplate, token, 524_288);
            KisRestThrottle.check(deadline);
            if (body == null) return readOnlyEmpty("PROVIDER_ERROR");
            if (!body.path("rt_cd").isTextual() || !"0".equals(body.path("rt_cd").asText())) {
                if (path.equals(QPATH+"psearch-result") && "MCA05918".equals(body.path("msg_cd").asText())) {
                    var empty=objectMapper.createObjectNode(); empty.put("rt_cd","0"); empty.putArray("output2");
                    return new ReadOnlySnapshot("EMPTY",Instant.now(),empty);
                }
                return readOnlyEmpty("PROVIDER_ERROR");
            }
            return new ReadOnlySnapshot("AVAILABLE",Instant.now(),body);
        } catch (Exception ignored) {
            return readOnlyEmpty(Thread.currentThread().isInterrupted()?"CANCELLED":KisRestThrottle.remaining(deadline)<=0?"BUDGET_EXCEEDED":"PROVIDER_ERROR");
        }
    }
    private ReadOnlySnapshot readOnlyEmpty(String status) {
        return new ReadOnlySnapshot(status,Instant.now(),objectMapper.createObjectNode());
    }
    /** Credentials stay inside the service; callers receive only the ephemeral WS approval. */
    public synchronized String fetchReadOnlyWsApproval(long deadline) {
        if (!isAvailable() || Thread.currentThread().isInterrupted() || KisRestThrottle.remaining(deadline)<=TimeUnit.SECONDS.toNanos(2)) return null;
        if (wsApproval!=null && Instant.now().isBefore(wsApprovalExpiry)) return wsApproval;
        try {
            var headers=new HttpHeaders(); headers.setContentType(MediaType.APPLICATION_JSON);
            String body=objectMapper.writeValueAsString(Map.of("grant_type","client_credentials","appkey",kisProperties.appKey(),"secretkey",kisProperties.appSecret()));
            var response=exchange(extendedRestTemplate,KIS_BASE+"/oauth2/Approval",HttpMethod.POST,new HttpEntity<>(body,headers),deadline);
            KisRestThrottle.check(deadline);
            if (!response.getStatusCode().is2xxSuccessful() || response.getBody()==null || response.getBody().length()>8192) return null;
            String approval=objectMapper.readTree(response.getBody()).path("approval_key").asText("");
            if (approval.isBlank() || approval.length()>1024) return null;
            wsApproval=approval; wsApprovalExpiry=Instant.now().plus(20,ChronoUnit.HOURS); return wsApproval;
        } catch (Exception ignored) { return null; }
    }

    @Autowired
    void configureExtendedClient(@Qualifier("kisExtendedEvidence") RestTemplate client) {
        this.extendedRestTemplate = client;
    }

    public ExtendedSnapshot fetchMinuteEvidence(String stockCode, Instant asOf, long deadlineNanos) {
        if (asOf == null) return emptyExtended("INVALID_INPUT", stockCode);
        String hour = asOf.atZone(KST).format(DateTimeFormatter.ofPattern("HHmmss"));
        return requestExtended(stockCode, "/uapi/domestic-stock/v1/quotations/inquire-time-itemchartprice",
            "FHKST03010200", "&FID_INPUT_HOUR_1=" + hour + "&FID_PW_DATA_INCU_YN=Y&FID_ETC_CLS_CODE=",
            "output2", deadlineNanos);
    }

    public ExtendedSnapshot fetchProgramEvidence(String stockCode, Instant asOf, long deadlineNanos) {
        if (asOf == null) return emptyExtended("INVALID_INPUT", stockCode);
        return requestExtended(stockCode, "/uapi/domestic-stock/v1/quotations/program-trade-by-stock",
            "FHPPG04650101", "", "output", deadlineNanos);
    }

    private ExtendedSnapshot emptyExtended(String status, String stockCode) {
        return new ExtendedSnapshot(status, stockCode, Instant.now(), objectMapper.createArrayNode());
    }

    private ExtendedSnapshot requestExtended(String stockCode, String path, String trId, String parameters,
                                             String outputField, long deadline) {
        if (!StockUniverseFilters.isKrxStockCode(stockCode)) return emptyExtended("INVALID_INPUT", stockCode);
        if (Thread.currentThread().isInterrupted()) return emptyExtended("CANCELLED", stockCode);
        if (KisRestThrottle.remaining(deadline) <= 0) return emptyExtended("BUDGET_EXCEEDED", stockCode);
        if (!isAvailable()) return emptyExtended("NOT_CONFIGURED", stockCode);
        try {
            String token = getAccessToken(extendedRestTemplate, deadline);
            if (token == null) return emptyExtended(Thread.currentThread().isInterrupted() ? "CANCELLED"
                : KisRestThrottle.remaining(deadline) <= 0 ? "BUDGET_EXCEEDED" : "TOKEN_UNAVAILABLE", stockCode);
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_JSON);
            headers.setBearerAuth(token);
            headers.set("appkey", kisProperties.appKey());
            headers.set("appsecret", kisProperties.appSecret());
            headers.set("tr_id", trId);
            String url = KIS_BASE + path + "?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=" + stockCode + parameters;
            ResponseEntity<String> response = exchange(extendedRestTemplate, url, HttpMethod.GET, new HttpEntity<>(headers), deadline);
            KisRestThrottle.check(deadline);
            if (!response.getStatusCode().is2xxSuccessful() || response.getBody() == null || response.getBody().length() > 262_144)
                return emptyExtended("PROVIDER_ERROR", stockCode);
            JsonNode root = objectMapper.readTree(response.getBody());
            if (!root.path("rt_cd").isTextual() || !"0".equals(root.path("rt_cd").asText()))
                return emptyExtended("PROVIDER_ERROR", stockCode);
            JsonNode rows = root.path(outputField);
            if (!rows.isArray()) return emptyExtended("INVALID_RESPONSE", stockCode);
            var bounded = objectMapper.createArrayNode();
            for (int i = 0; i < Math.min(30, rows.size()); i++) bounded.add(rows.get(i).deepCopy());
            return new ExtendedSnapshot("AVAILABLE", stockCode, Instant.now(), bounded);
        } catch (Exception e) {
            // Request URLs, headers, bodies and exception messages can contain credentials.
            return emptyExtended(Thread.currentThread().isInterrupted() ? "CANCELLED"
                : KisRestThrottle.remaining(deadline) <= 0 ? "BUDGET_EXCEEDED" : "PROVIDER_ERROR", stockCode);
        }
    }

    private ResponseEntity<String> exchange(RestTemplate client, String url, HttpMethod method, HttpEntity<?> entity) {
        return exchange(client, url, method, entity, Long.MAX_VALUE);
    }

    private ResponseEntity<String> exchange(RestTemplate client, String url, HttpMethod method, HttpEntity<?> entity, long deadline) {
        KisRestThrottle.await(deadline);
        return client.exchange(url, method, entity, String.class);
    }

    public KisApiService(KisProperties kisProperties, RestTemplate restTemplate, ObjectMapper objectMapper) {
        this.kisProperties = kisProperties;
        this.restTemplate = restTemplate;
        this.objectMapper = objectMapper;
    }

    public boolean isAvailable() {
        return kisProperties.appKey() != null && !kisProperties.appKey().isBlank()
            && kisProperties.appSecret() != null && !kisProperties.appSecret().isBlank();
    }

    /** 만료된 캐시 엔트리 정리 (5분마다) */
    @Scheduled(fixedDelay = 300_000)
    public void cleanExpiredCache() {
        int before = cache.size();
        cache.entrySet().removeIf(e -> !e.getValue().isValid());
        int removed = before - cache.size();
        if (removed > 0) {
            log.debug("[KIS] Cache cleanup: removed {} expired entries ({} remaining)", removed, cache.size());
        }
    }

    // ══════════════════════════════════════════════════
    // 토큰 관리 — 더블체크 락 패턴으로 동시성 성능 개선 (v2.8.4)
    // 빠른 경로: 토큰 유효 시 락 미획득 (volatile read 만)
    // 느린 경로: 만료/쿨다운 시 synchronized refresh
    // ══════════════════════════════════════════════════

    private String getAccessToken() {
        return getAccessToken(restTemplate, Long.MAX_VALUE);
    }

    private String getAccessToken(RestTemplate client, long deadline) {
        // 빠른 경로 — 토큰 유효하면 바로 반환 (락 미획득)
        String tok = this.accessToken;
        Instant exp = this.tokenExpiry;
        if (tok != null && Instant.now().isBefore(exp)) {
            return tok;
        }
        return refreshAccessToken(client, deadline);
    }

    private String refreshAccessToken(RestTemplate client, long deadline) {
        boolean acquired = false;
        try {
            KisRestThrottle.check(deadline);
            acquired = tokenRefreshLock.tryLock(KisRestThrottle.remaining(deadline), TimeUnit.NANOSECONDS);
            if (!acquired) return null;
            return refreshAccessTokenLocked(client, deadline);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        } finally {
            if (acquired) tokenRefreshLock.unlock();
        }
    }

    private String refreshAccessTokenLocked(RestTemplate client, long deadline) {
        // 더블체크: 다른 스레드가 이미 갱신했을 수 있음
        if (accessToken != null && Instant.now().isBefore(tokenExpiry)) {
            return accessToken;
        }
        // 토큰 발급 실패 후 쿨다운 (2분) — 연속 호출 방지
        if (Instant.now().isBefore(tokenErrorCooldown)) {
            return null;
        }

        try {
            String url = KIS_BASE + "/oauth2/tokenP";
            Map<String, String> body = Map.of(
                "grant_type", "client_credentials",
                "appkey", kisProperties.appKey(),
                "appsecret", kisProperties.appSecret()
            );

            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_JSON);

            ResponseEntity<String> response = exchange(client,
                url, HttpMethod.POST, new HttpEntity<>(objectMapper.writeValueAsString(body), headers), deadline);
            // An issued token remains valid for other callers even if this scan ran out of time.
            JsonNode root = objectMapper.readTree(response.getBody());
            String newToken = root.path("access_token").asText(null);

            if (newToken == null || newToken.isBlank()) {
                log.error("[KIS] 토큰 발급 실패");
                return null;
            }

            Instant now = Instant.now();
            Instant refresh = refreshAt(root, now);
            if (!refresh.isAfter(now)) {
                tokenErrorCooldown = now.plusSeconds(65);
                log.warn("[KIS] Token already expired");
                return null;
            }
            tokenExpiry = refresh;
            accessToken = newToken;
            log.info("[KIS] 토큰 발급 성공 (갱신 예정: {})", tokenExpiry);
            return accessToken;
        } catch (Exception e) {
            if (Thread.currentThread().isInterrupted() || KisRestThrottle.remaining(deadline) <= 0
                || e instanceof IllegalStateException) return null;
            log.error("[KIS] 토큰 발급 오류 (2분 쿨다운)");
            tokenErrorCooldown = Instant.now().plus(2, ChronoUnit.MINUTES);
            return null;
        }
    }

    // Reissued tokens can retain an earlier expiry. A relative TTL alone can overstate their life.
    static Instant refreshAt(JsonNode token, Instant now) {
        long ttl = Math.min(86400L, Math.max(0L, token.path("expires_in").asLong(86400L)));
        Instant end = now.plusSeconds(ttl);
        String timestamp = token.path("access_token_token_expired").asText("").trim();
        if (!timestamp.isEmpty()) {
            try {
                Instant absolute = java.time.LocalDateTime.parse(timestamp.replace(' ', 'T')).atZone(KST).toInstant();
                if (absolute.isBefore(end)) end = absolute;
            } catch (java.time.format.DateTimeParseException invalid) {
                log.warn("[KIS] Invalid absolute expiry, limiting cached token lifetime");
                end = now.plusSeconds(Math.min(ttl, 300L));
            }
        }
        long remaining = Duration.between(now, end).getSeconds();
        return end.minusSeconds(Math.min(300L, Math.max(0, remaining / 10)));
    }

    // A late response for the previous token must not invalidate a concurrent refresh.
    private String replaceRejected(String rejected, RestTemplate client, long deadline) {
        boolean acquired = false;
        try {
            KisRestThrottle.check(deadline);
            acquired = tokenRefreshLock.tryLock(KisRestThrottle.remaining(deadline), TimeUnit.NANOSECONDS);
            if (!acquired) return null;
            if (rejected.equals(accessToken)) {
                accessToken = null;
                tokenExpiry = Instant.EPOCH;
                Instant now = Instant.now();
                if (now.isBefore(nextRejectionRefresh)) {
                    tokenErrorCooldown = nextRejectionRefresh;
                    return null;
                }
                String replacement = refreshAccessTokenLocked(client, deadline);
                if (replacement != null) nextRejectionRefresh = now.plusSeconds(65);
                return replacement;
            }
            return refreshAccessTokenLocked(client, deadline);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            return null;
        } finally {
            if (acquired) tokenRefreshLock.unlock();
        }
    }

    private HttpHeaders buildHeaders(String trId) {
        return buildHeaders(trId, getAccessToken());
    }

    private HttpHeaders buildHeaders(String trId, String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        headers.set("authorization", "Bearer " + token);
        headers.set("appkey", kisProperties.appKey());
        headers.set("appsecret", kisProperties.appSecret());
        headers.set("tr_id", trId);
        headers.set("custtype", "P");
        return headers;
    }

    // ══════════════════════════════════════════════════
    // 현재가 시세 조회
    // ══════════════════════════════════════════════════

    /**
     * 종목 현재가 시세 조회 (FHKST01010100)
     */
    public Map<String, String> fetchCurrentPrice(String stockCode) {
        return fetchCurrentPrice(stockCode, Long.MAX_VALUE);
    }

    Map<String, String> fetchCurrentPrice(String stockCode, long deadline) {
        if (!isAvailable() || stockCode == null || !stockCode.matches("\\d{6}") || rankingDeadlineReached(deadline)) return Map.of();
        String cacheKey = "kis_price_" + stockCode;
        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) {
            try {
                return objectMapper.readValue(cached.data(), Map.class);
            } catch (Exception ignored) {}
        }

        try {
            String url = KIS_BASE + "/uapi/domestic-stock/v1/quotations/inquire-price"
                + "?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=" + stockCode;
            JsonNode root = marketRead(url, "FHKST01010100", deadline);
            if (root == null) return Map.of();
            JsonNode output = root.path("output");
            if (!isPositivePrice(output.path("stck_prpr").asText(""))) return Map.of();
            Map<String, String> result = new LinkedHashMap<>();
            // ★ v2.8.10 (2026-04-29): 종목명(hts_kor_isnm) 노출 — AI가 LS네트웍스를 "LS"로 축약하는 문제 해결
            result.put("종목명", output.path("hts_kor_isnm").asText(""));
            result.put("현재가", output.path("stck_prpr").asText(""));
            result.put("전일대비", output.path("prdy_vrss").asText(""));
            result.put("등락률", output.path("prdy_ctrt").asText("") + "%");
            result.put("거래량", output.path("acml_vol").asText(""));
            result.put("거래대금", output.path("acml_tr_pbmn").asText(""));
            result.put("시가", output.path("stck_oprc").asText(""));
            result.put("고가", output.path("stck_hgpr").asText(""));
            result.put("저가", output.path("stck_lwpr").asText(""));
            result.put("52주최고", output.path("w52_hgpr").asText(""));
            result.put("52주최저", output.path("w52_lwpr").asText(""));
            result.put("PER", output.path("per").asText(""));
            result.put("PBR", output.path("pbr").asText(""));
            result.put("시가총액", output.path("hts_avls").asText(""));

            result.put("name", output.path("hts_kor_isnm").asText(""));
            result.put("currentPrice", output.path("stck_prpr").asText(""));
            result.put("changeRate", output.path("prdy_ctrt").asText("") + "%");
            result.put("volume", output.path("acml_vol").asText(""));
            result.put("stockCode", stockCode);
            result.put("source", "KIS OpenAPI");
            result.put("exchange", "KRX");
            result.put("fetchedAt", Instant.now().toString());

            cache.put(cacheKey, new CachedEntry(objectMapper.writeValueAsString(result),
                Instant.now().plus(1, ChronoUnit.MINUTES)));
            return result;
        } catch (Exception e) {
            log.warn("[KIS] 현재가 처리 실패 ({}): {}", stockCode, e.getClass().getSimpleName());
            return Map.of();
        }
    }

    // ══════════════════════════════════════════════════
    // 일봉 시세 조회 (과거 OHLC — 소급 성과검증용)
    // ══════════════════════════════════════════════════

    /** 일봉 한 건. 과거 특정 일자의 확정 시세이므로 값이 바뀌지 않는다. */
    public record DailyOhlc(
        LocalDate date,
        long open,
        long high,
        long low,
        long close,
        long volume
    ) {}

    /**
     * 국내주식 기간별 시세(일봉) 조회 — TR {@code FHKST03010100}.
     *
     * <p>현재가 API({@link #fetchCurrentPrice})는 "지금" 값만 주므로 과거 일자의 종가/고가/저가를
     * 알 수 없다. 종가매매 추천의 소급 성과검증은 이 메서드로 평가일 OHLC를 확보한다.
     *
     * <p>과거 확정 시세는 변하지 않으므로 6시간 캐시한다. 실패 시 빈 맵(fail-open).
     *
     * @return 일자 -> OHLC. 조회 실패/미설정 시 빈 맵.
     */
    public Map<LocalDate, DailyOhlc> fetchDailyOhlc(String stockCode, LocalDate from, LocalDate to) {
        if (!isAvailable() || stockCode == null || stockCode.isBlank() || from == null || to == null) {
            return Map.of();
        }
        if (from.isAfter(to)) return Map.of();

        DateTimeFormatter fmt = DateTimeFormatter.ofPattern("yyyyMMdd");
        String cacheKey = "kis_daily_" + stockCode + "_" + from.format(fmt) + "_" + to.format(fmt);
        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) {
            try {
                List<DailyOhlc> list = objectMapper.readValue(cached.data(),
                    objectMapper.getTypeFactory().constructCollectionType(List.class, DailyOhlc.class));
                return toDateMap(list);
            } catch (Exception ignored) {}
        }

        String token = getAccessToken();
        if (token == null) return Map.of();

        String url = KIS_BASE + "/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice"
            + "?FID_COND_MRKT_DIV_CODE=J"
            + "&FID_INPUT_ISCD=" + stockCode
            + "&FID_INPUT_DATE_1=" + from.format(fmt)
            + "&FID_INPUT_DATE_2=" + to.format(fmt)
            + "&FID_PERIOD_DIV_CODE=D"
            + "&FID_ORG_ADJ_PRC=0";
        HttpHeaders headers = buildHeaders("FHKST03010100");

        String responseBody = null;
        for (int attempt = 1; attempt <= MAX_RETRIES; attempt++) {
            try {
                ResponseEntity<String> resp = exchange(restTemplate,
                    url, HttpMethod.GET, new HttpEntity<>(headers));
                if (!resp.getStatusCode().is2xxSuccessful() || resp.getBody() == null) {
                    if (attempt < MAX_RETRIES) { sleepBackoff(attempt); continue; }
                    return Map.of();
                }
                responseBody = resp.getBody();
                break;
            } catch (org.springframework.web.client.HttpStatusCodeException hse) {
                String body = hse.getResponseBodyAsString();
                boolean isRateLimit = body != null
                    && (body.contains("EGW00201") || body.contains("초당") || body.contains("rate"));
                if (isRateLimit && attempt < MAX_RETRIES) {
                    sleepBackoff(attempt);
                    continue;
                }
                log.warn("[KIS] 일봉 HTTP {} ({}): {}", hse.getStatusCode(), stockCode,
                    body != null && body.length() > 200 ? body.substring(0, 200) : body);
                return Map.of();
            } catch (Exception e) {
                if (attempt < MAX_RETRIES) { sleepBackoff(attempt); continue; }
                log.warn("[KIS] 일봉 조회 실패 ({}): {}", stockCode, e.getMessage());
                return Map.of();
            }
        }
        if (responseBody == null) return Map.of();

        try {
            JsonNode output = objectMapper.readTree(responseBody).path("output2");
            if (!output.isArray() || output.isEmpty()) return Map.of();

            List<DailyOhlc> candles = new ArrayList<>();
            for (JsonNode item : output) {
                String day = item.path("stck_bsop_date").asText("");
                if (day.length() != 8) continue;
                long close = parseLong(item.path("stck_clpr").asText("0"));
                if (close <= 0) continue;
                candles.add(new DailyOhlc(
                    LocalDate.parse(day, fmt),
                    parseLong(item.path("stck_oprc").asText("0")),
                    parseLong(item.path("stck_hgpr").asText("0")),
                    parseLong(item.path("stck_lwpr").asText("0")),
                    close,
                    parseLong(item.path("acml_vol").asText("0"))
                ));
            }
            if (candles.isEmpty()) return Map.of();

            cache.put(cacheKey, new CachedEntry(objectMapper.writeValueAsString(candles),
                Instant.now().plus(6, ChronoUnit.HOURS)));
            return toDateMap(candles);
        } catch (Exception e) {
            log.warn("[KIS] 일봉 파싱 실패 ({}): {}", stockCode, e.getMessage());
            return Map.of();
        }
    }

    private static Map<LocalDate, DailyOhlc> toDateMap(List<DailyOhlc> candles) {
        Map<LocalDate, DailyOhlc> result = new LinkedHashMap<>();
        for (DailyOhlc c : candles) {
            if (c != null && c.date() != null) result.put(c.date(), c);
        }
        return result;
    }

    private static final int MAX_RETRIES = 3;
    private static final long BASE_BACKOFF_MS = 300L;

    private static void sleepBackoff(int attempt) {
        try {
            // 지수 백오프 (attempt 1 → 300ms, 2 → 600ms)
            Thread.sleep(BASE_BACKOFF_MS * attempt);
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
        }
    }

    // ══════════════════════════════════════════════════
    // 투자자별 매매 동향 (외국인/기관 수급)
    // ══════════════════════════════════════════════════

    /**
     * 투자자별 매매 동향 조회 (FHKST01010900) — 최근 N일
     */
    public String fetchInvestorTrend(String stockCode, int days) {
        if (!isAvailable()) return "";

        String cacheKey = "kis_investor_" + stockCode + "_" + days;
        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) return cached.data();

        try {
            String token = getAccessToken();
            if (token == null) return "";

            String url = KIS_BASE + "/uapi/domestic-stock/v1/quotations/inquire-investor"
                + "?FID_COND_MRKT_DIV_CODE=J"
                + "&FID_INPUT_ISCD=" + stockCode;

            HttpHeaders headers = buildHeaders("FHKST01010900");
            ResponseEntity<String> resp = exchange(restTemplate, url, HttpMethod.GET, new HttpEntity<>(headers));
            if (!resp.getStatusCode().is2xxSuccessful() || resp.getBody() == null) return "";
            JsonNode outputArr = objectMapper.readTree(resp.getBody()).path("output");

            if (!outputArr.isArray() || outputArr.isEmpty()) return "";

            StringBuilder sb = new StringBuilder();
            sb.append("📈 투자자별 매매 동향 (최근 ").append(days).append("일)\n");

            long foreignTotal = 0, institutionTotal = 0, individualTotal = 0;
            int count = 0;

            for (JsonNode day : outputArr) {
                if (count >= days) break;
                String date = day.path("stck_bsop_date").asText("");
                long foreign = parseLong(day.path("frgn_ntby_qty").asText("0"));
                long institution = parseLong(day.path("orgn_ntby_qty").asText("0"));
                long individual = parseLong(day.path("prsn_ntby_qty").asText("0"));

                if (!date.isEmpty() && date.length() == 8) {
                    date = date.substring(4, 6) + "/" + date.substring(6, 8);
                }

                sb.append(String.format("  %s: 외국인 %+,d | 기관 %+,d | 개인 %+,d\n",
                    date, foreign, institution, individual));

                foreignTotal += foreign;
                institutionTotal += institution;
                individualTotal += individual;
                count++;
            }

            if (count > 0) {
                sb.append(String.format("  ── 합계: 외국인 %+,d | 기관 %+,d | 개인 %+,d\n",
                    foreignTotal, institutionTotal, individualTotal));

                // 수급 판단
                String verdict;
                if (foreignTotal > 0 && institutionTotal > 0) verdict = "🟢 쌍끌이 매수 (강세 수급)";
                else if (foreignTotal > 0) verdict = "🟡 외국인 매수 우위";
                else if (institutionTotal > 0) verdict = "🟡 기관 매수 우위";
                else if (foreignTotal < 0 && institutionTotal < 0) verdict = "🔴 쌍끌이 매도 (약세 수급)";
                else verdict = "⚪ 혼조";
                sb.append("  수급 판단: ").append(verdict).append("\n");
            }

            String result = sb.toString();
            cache.put(cacheKey, new CachedEntry(result, Instant.now().plus(10, ChronoUnit.MINUTES)));
            return result;
        } catch (Exception e) {
            log.warn("[KIS] 투자자 동향 조회 실패 ({}): {}", stockCode, e.getMessage());
            return "";
        }
    }

    // ══════════════════════════════════════════════════
    // 주요 지수 조회 (코스피/코스닥)
    // ══════════════════════════════════════════════════

    public String fetchMarketIndices() {
        if (!isAvailable()) return "";

        String cacheKey = "kis_indices";
        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) return cached.data();

        try {
            StringBuilder sb = new StringBuilder();
            sb.append("📊 KIS 실시간 시장 지수\n");

            // 코스피
            Map<String, String> kospi = fetchIndexPrice("0001");
            if (!kospi.isEmpty()) {
                sb.append("  KOSPI: ").append(kospi.get("현재가"))
                  .append(" (").append(kospi.get("등락률")).append(")")
                  .append(" 거래대금: ").append(formatBillion(kospi.get("거래대금"))).append("\n");
            }

            // 코스닥
            Map<String, String> kosdaq = fetchIndexPrice("1001");
            if (!kosdaq.isEmpty()) {
                sb.append("  KOSDAQ: ").append(kosdaq.get("현재가"))
                  .append(" (").append(kosdaq.get("등락률")).append(")")
                  .append(" 거래대금: ").append(formatBillion(kosdaq.get("거래대금"))).append("\n");
            }

            String now = LocalDate.now(KST).format(DateTimeFormatter.ofPattern("yyyy-MM-dd"));
            sb.append("  조회시각: ").append(now).append(" KST\n");

            String result = sb.toString();
            cache.put(cacheKey, new CachedEntry(result, Instant.now().plus(10, ChronoUnit.MINUTES)));
            return result;
        } catch (Exception e) {
            log.warn("[KIS] 지수 조회 실패: {}", e.getMessage());
            return "";
        }
    }

    private Map<String, String> fetchIndexPrice(String indexCode) {
        try {
            String url = KIS_BASE + "/uapi/domestic-stock/v1/quotations/inquire-index-price"
                + "?FID_COND_MRKT_DIV_CODE=U"
                + "&FID_INPUT_ISCD=" + indexCode;

            HttpHeaders headers = buildHeaders("FHPUP02100000");
            ResponseEntity<String> resp = exchange(restTemplate, url, HttpMethod.GET, new HttpEntity<>(headers));
            if (!resp.getStatusCode().is2xxSuccessful() || resp.getBody() == null) return Map.of();
            JsonNode output = objectMapper.readTree(resp.getBody()).path("output");

            Map<String, String> result = new LinkedHashMap<>();
            result.put("현재가", output.path("bstp_nmix_prpr").asText(""));
            result.put("등락률", output.path("bstp_nmix_prdy_ctrt").asText("") + "%");
            result.put("거래대금", output.path("acml_tr_pbmn").asText(""));
            return result;
        } catch (Exception e) {
            return Map.of();
        }
    }

    // ══════════════════════════════════════════════════
    // 통합: 종목 KIS 데이터 → AI 프롬프트용 텍스트
    // ══════════════════════════════════════════════════

    /**
     * 특정 종목의 KIS 실시간 시세 + 수급 데이터를 AI 프롬프트용 텍스트로 포맷.
     */
    public String fetchFormattedKisData(String stockCode) {
        if (!isAvailable()) return "";

        String cacheKey = "kis_formatted_" + stockCode;
        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) return cached.data();

        try {
            StringBuilder text = new StringBuilder();
            text.append("\n━━━ KIS 실시간 시장 데이터 (").append(stockCode).append(") ━━━\n");

            // 현재가
            Map<String, String> price = fetchCurrentPrice(stockCode);
            if (!price.isEmpty()) {
                text.append("💰 현재가: ").append(formatPrice(price.get("현재가"))).append("원");
                text.append(" (전일대비: ").append(formatPrice(price.get("전일대비"))).append("원, ");
                text.append(price.get("등락률")).append(")\n");
                text.append("  시가: ").append(formatPrice(price.get("시가"))).append("원");
                text.append(" / 고가: ").append(formatPrice(price.get("고가"))).append("원");
                text.append(" / 저가: ").append(formatPrice(price.get("저가"))).append("원\n");
                text.append("  거래량: ").append(formatVolume(price.get("거래량")));
                text.append(" / 거래대금: ").append(formatBillion(price.get("거래대금"))).append("\n");
                if (!price.get("PER").isEmpty()) text.append("  PER: ").append(price.get("PER"));
                if (!price.get("PBR").isEmpty()) text.append(" / PBR: ").append(price.get("PBR"));
                if (!price.get("시가총액").isEmpty()) text.append(" / 시총: ").append(formatBillion(price.get("시가총액")));
                text.append("\n");
                text.append("  52주 최고: ").append(formatPrice(price.get("52주최고"))).append("원");
                text.append(" / 52주 최저: ").append(formatPrice(price.get("52주최저"))).append("원\n");
            }

            // 투자자별 매매 동향 (5일)
            String investor = fetchInvestorTrend(stockCode, 5);
            if (!investor.isEmpty()) text.append(investor);

            text.append("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

            String result = text.toString();
            cache.put(cacheKey, new CachedEntry(result, Instant.now().plus(10, ChronoUnit.MINUTES)));
            return result;
        } catch (Exception e) {
            log.warn("[KIS] {} 통합 데이터 조회 실패: {}", stockCode, e.getMessage());
            return "";
        }
    }

    // ══════════════════════════════════════════════════
    // 시총 상위 종목 수급 요약 (수급분석용)
    // ══════════════════════════════════════════════════

    /**
     * 주요 종목들의 수급 요약 — 수급분석 모드에서 AI 프롬프트에 주입
     */
    public String fetchTopStocksSupplySummary(List<String> stockCodes) {
        if (!isAvailable() || stockCodes == null || stockCodes.isEmpty()) return "";

        String cacheKey = "kis_supply_summary";
        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) return cached.data();

        try {
            StringBuilder sb = new StringBuilder();
            sb.append("\n━━━ KIS 실시간 수급 데이터 (주요 종목) ━━━\n");
            sb.append("⚠️ 출처: 한국투자증권 OpenAPI (실제 거래소 데이터)\n\n");

            int success = 0;
            for (String code : stockCodes) {
                if (success >= 20) break; // 최대 20종목

                try {
                    Map<String, String> price = fetchCurrentPrice(code);
                    String investor = fetchInvestorTrend(code, 3);

                    if (price.isEmpty()) continue;

                    sb.append("▶ ").append(code);
                    sb.append(" | ").append(formatPrice(price.get("현재가"))).append("원");
                    sb.append(" (").append(price.get("등락률")).append(")\n");

                    if (!investor.isEmpty()) {
                        // 투자자 동향에서 합계 라인만 추출
                        for (String line : investor.split("\n")) {
                            if (line.contains("합계") || line.contains("수급 판단")) {
                                sb.append("  ").append(line.trim()).append("\n");
                            }
                        }
                    }
                    success++;

                    // API 호출 간 간격 (초당 20건 제한)
                    Thread.sleep(100);
                } catch (Exception e) {
                    log.debug("[KIS] {} 수급 조회 실패: {}", code, e.getMessage());
                }
            }

            sb.append("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

            String result = sb.toString();
            cache.put(cacheKey, new CachedEntry(result, Instant.now().plus(10, ChronoUnit.MINUTES)));
            return result;
        } catch (Exception e) {
            log.warn("[KIS] 수급 요약 조회 실패: {}", e.getMessage());
            return "";
        }
    }

    // ══════════════════════════════════════════════════
    // 🔥 실시간 순위 조회 (거래량/등락률/외국인)
    // ══════════════════════════════════════════════════

    /**
     * 거래량 순위 TOP 20 (FHPST01710000)
     */
    public String fetchVolumeRanking() {
        List<RankedStock> stocks = fetchVolumeRankingStocks(20);
        if (stocks.isEmpty()) return "";
        StringBuilder text = new StringBuilder("\n📊 거래량 순위 TOP 20\n출처: KIS OpenAPI (KRX)\n");
        int rank = 1;
        for (RankedStock stock : stocks) {
            text.append(String.format("  %2d. %s(%s) %s원 (%s%%) 거래량: %s\n", rank++,
                stock.name(), stock.code(), formatPrice(stock.currentPrice()), stock.changeRate(), formatVolume(stock.volume())));
        }
        return text.toString();
    }

    /**
     * 등락률 순위 TOP 20 (FHPST01700000), 거래량 순위와 독립된 후보 풀.
     */
    public String fetchGainersRanking() {
        List<RankedStock> stocks = fetchGainersRankingStocks(20);
        if (stocks.isEmpty()) return "";
        StringBuilder text = new StringBuilder("\n🚀 등락률 상위 TOP 20\n출처: KIS OpenAPI (KRX 등락률 순위)\n");
        int rank = 1;
        for (RankedStock stock : stocks) {
            text.append(String.format("  %2d. %s(%s) %s원 (%s%%) 거래량: %s\n", rank++,
                stock.name(), stock.code(), formatPrice(stock.currentPrice()), stock.changeRate(), formatVolume(stock.volume())));
        }
        return text.toString();
    }

    /**
     * 외국인 순매수 상위 (기간별 매매동향 — 당일)
     */
    public String fetchForeignNetBuyRanking() {
        List<RankedStock> stocks = fetchForeignNetBuyRankingStocks(15);
        if (stocks.isEmpty()) return "";
        StringBuilder text = new StringBuilder("\n🌍 외국인 순매수 상위\n출처: KIS OpenAPI (KRX), 포착 시세는 별도 현재가 확인 필요\n");
        int rank = 1;
        for (RankedStock stock : stocks) {
            text.append(String.format("  %2d. %s(%s) %s원 (%s%%) 외국인 %+,d주\n", rank++,
                stock.name(), stock.code(), formatPrice(stock.currentPrice()), stock.changeRate(), stock.foreignNetBuy()));
        }
        return text.toString();
    }

    /**
     * 공통 순위 조회 (거래량/등락률 — volume-rank API 사용)
     */
    public List<RankedStock> fetchForeignNetBuyRankingStocks(int limit) {
        return fetchForeignNetBuyRankingSnapshot(limit).rows();
    }

    public SourceBatch<RankedStock> fetchForeignNetBuyRankingSnapshot(int limit) {
        return fetchForeignNetBuyRankingSnapshot(limit, Long.MAX_VALUE);
    }

    SourceBatch<RankedStock> fetchForeignNetBuyRankingSnapshot(int limit, long deadlineNanos) {
        if (!isAvailable() || limit <= 0 || rankingDeadlineReached(deadlineNanos)) return SourceBatch.unavailable();
        int resultLimit = Math.min(limit, 100);
        Duration ttl = Duration.ofMinutes(1);

        String cacheKey = "kis_rank_foreign_structured_" + limit;
        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) {
            try {
                List<RankedStock> rows = objectMapper.readValue(cached.data(),
                    objectMapper.getTypeFactory().constructCollectionType(List.class, RankedStock.class));
                return rankingDeadlineReached(deadlineNanos) ? SourceBatch.unavailable()
                    : new SourceBatch<>(rows, cached.expiry().minus(ttl), true);
            } catch (Exception ignored) {}
        }

        try {
            String url = KIS_BASE + "/uapi/domestic-stock/v1/quotations/foreign-institution-total"
                + "?FID_COND_MRKT_DIV_CODE=V"
                + "&FID_COND_SCR_DIV_CODE=16449"
                + "&FID_INPUT_ISCD=0000"
                + "&FID_DIV_CLS_CODE=0"
                + "&FID_RANK_SORT_CLS_CODE=0"
                + "&FID_ETC_CLS_CODE=0";

            JsonNode root = marketRead(url, "FHPTJ04400000", deadlineNanos);
            if (root == null) return SourceBatch.unavailable();
            JsonNode output = root.path("output");
            if (!output.isArray()) return SourceBatch.unavailable();

            List<RankedStock> stocks = new ArrayList<>();
            boolean complete = true;
            for (JsonNode item : output) {
                String name = item.path("hts_kor_isnm").asText("");
                String code = item.path("mksc_shrn_iscd").asText("");
                Long netBuy = strictInvestorQuantity(item.path("frgn_ntby_qty"));
                if (StockUniverseFilters.isMixedCodeProduct(name, code)) continue;
                if (name.isBlank() || !StockUniverseFilters.isKrxStockCode(code) || netBuy == null
                    || !isPositivePrice(item.path("stck_prpr").asText(""))) {
                    complete = false;
                    continue;
                }
                if (netBuy <= 0) continue;
                if (!isRankingChange(item)) complete = false;
                stocks.add(new RankedStock(
                    name,
                    code,
                    item.path("stck_prpr").asText(""),
                    item.path("prdy_ctrt").asText(""),
                    item.path("acml_vol").asText(""),
                    netBuy
                ));
            }

            stocks.sort(Comparator.comparingLong(RankedStock::foreignNetBuy).reversed().thenComparing(RankedStock::code));
            stocks = List.copyOf(stocks.subList(0, Math.min(resultLimit, stocks.size())));
            if (rankingDeadlineReached(deadlineNanos)) return SourceBatch.unavailable();
            Instant fetchedAt = Instant.now();
            if (complete) cache.put(cacheKey, new CachedEntry(objectMapper.writeValueAsString(stocks), fetchedAt.plus(ttl)));
            return new SourceBatch<>(stocks, fetchedAt, complete);
        } catch (Exception e) {
            log.warn("[KIS] structured foreign net buy ranking unavailable");
            return SourceBatch.unavailable();
        }
    }

    public List<RankedStock> fetchVolumeRankingStocks(int limit) {
        return fetchRankingStocks("kis_rank_volume_structured_" + limit, "FHPST01710000",
            "/uapi/domestic-stock/v1/quotations/volume-rank", "J", limit, false, Duration.ofMinutes(10));
    }

    public List<RankedStock> fetchGainersRankingStocks(int limit) {
        return fetchRankingStocks("kis_rank_gainers_structured_" + limit, "FHPST01700000",
            "/uapi/domestic-stock/v1/ranking/fluctuation", "J", limit, true, Duration.ofMinutes(10));
    }

    public List<RankedStock> fetchRealtimeVolumeRankingStocks(int limit) {
        return fetchRealtimeVolumeRankingSnapshot(limit).rows();
    }

    public SourceBatch<RankedStock> fetchRealtimeVolumeRankingSnapshot(int limit) {
        return fetchRealtimeVolumeRankingSnapshot(limit, Long.MAX_VALUE);
    }

    SourceBatch<RankedStock> fetchRealtimeVolumeRankingSnapshot(int limit, long deadlineNanos) {
        return fetchRankingSnapshot("kis_rt_rank_volume_structured_" + limit, "FHPST01710000",
            "/uapi/domestic-stock/v1/quotations/volume-rank", "J", limit, false, Duration.ofSeconds(50), false, deadlineNanos);
    }

    public List<RankedStock> fetchRealtimeTurnoverRankingStocks(int limit) {
        return fetchRealtimeTurnoverRankingSnapshot(limit).rows();
    }

    public SourceBatch<RankedStock> fetchRealtimeTurnoverRankingSnapshot(int limit) {
        return fetchRealtimeTurnoverRankingSnapshot(limit, Long.MAX_VALUE);
    }

    SourceBatch<RankedStock> fetchRealtimeTurnoverRankingSnapshot(int limit, long deadlineNanos) {
        return fetchRankingSnapshot("kis_rt_rank_turnover_structured_" + limit, "FHPST01710000",
            "/uapi/domestic-stock/v1/quotations/volume-rank", "J", limit, false, Duration.ofSeconds(50), true, deadlineNanos);
    }
    public List<RankedStock> fetchRealtimeGainersRankingStocks(int limit) {
        return fetchRealtimeGainersRankingSnapshot(limit).rows();
    }

    public SourceBatch<RankedStock> fetchRealtimeGainersRankingSnapshot(int limit) {
        return fetchRealtimeGainersRankingSnapshot(limit, Long.MAX_VALUE);
    }

    SourceBatch<RankedStock> fetchRealtimeGainersRankingSnapshot(int limit, long deadlineNanos) {
        return fetchRankingSnapshot("kis_rt_rank_gainers_structured_" + limit, "FHPST01700000",
            "/uapi/domestic-stock/v1/ranking/fluctuation", "J", limit, true, Duration.ofSeconds(50), false, deadlineNanos);
    }

    public InvestorFlowSnapshot fetchInvestorFlowSnapshot(String stockCode, int days) {
        return readInvestorFlow(stockCode, days, null, Long.MAX_VALUE);
    }

    /** Existing investor endpoint through the short client, without enabling extended evidence. */
    public InvestorFlowSnapshot fetchInvestorFlowSnapshot(String stockCode, int days, long deadlineNanos) {
        return readInvestorFlow(stockCode, days, null, deadlineNanos);
    }

    /** The exact completed session window shares the short client's existing time budget. */
    public InvestorFlowSnapshot fetchInvestorFlowSnapshot(String stockCode, int days, LocalDate expectedEnd, long deadlineNanos) {
        return readInvestorFlow(stockCode, days, expectedEnd, deadlineNanos);
    }

    static final Duration BOUNDED_INVESTOR_FLOW_AGE = Duration.ofSeconds(180);
    private static final LocalTime INVESTOR_FLOW_COMPLETION_KST = LocalTime.of(16, 0);

    static LocalDate latestCompletedInvestorFlowDate(Instant asOf) {
        var local = asOf.atZone(KST);
        LocalDate today = local.toLocalDate();
        return KoreanMarketCalendar.isTradingDay(today) && !local.toLocalTime().isBefore(INVESTOR_FLOW_COMPLETION_KST)
            ? today : KoreanMarketCalendar.previousTradingDay(today);
    }

    static LocalDate firstInvestorFlowDate(LocalDate end, int days) {
        if (end == null || !KoreanMarketCalendar.isTradingDay(end)) return null;
        LocalDate start = end;
        for (int offset = 1; offset < days && start != null; offset++) {
            start = KoreanMarketCalendar.previousTradingDay(start);
        }
        return start;
    }

    static boolean isCompletedInvestorFlowDate(LocalDate date, Instant asOf) {
        LocalDate latestCompleted = latestCompletedInvestorFlowDate(asOf);
        return latestCompleted != null && !date.isAfter(latestCompleted);
    }

    private InvestorFlowSnapshot readInvestorFlow(String stockCode, int days, LocalDate expectedEnd,
                                                            long deadline) {
        if (!isAvailable() || stockCode == null || !stockCode.matches("[0-9]{6}") || days < 1 || days > 30
            || Thread.currentThread().isInterrupted() || KisRestThrottle.remaining(deadline) <= 0) return null;

        Instant requestedAt = Instant.now();
        LocalDate expectedStart = firstInvestorFlowDate(expectedEnd, days);
        if (expectedEnd != null && (expectedStart == null || !isCompletedInvestorFlowDate(expectedEnd, requestedAt))) return null;

        String cacheKey = "kis_investor_structured_" + stockCode + "_" + days
            + (expectedEnd == null ? "" : "_" + expectedEnd);
        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) {
            try {
                InvestorFlowSnapshot stored = objectMapper.readValue(cached.data(), InvestorFlowSnapshot.class);
                if (stockCode.equals(stored.code()) && stored.days() == days && stored.fetchedAt() != null
                    && stored.fromDate() != null && stored.toDate() != null
                    && !stored.fetchedAt().isAfter(requestedAt)
                    && (expectedEnd == null || expectedEnd.toString().equals(stored.toDate())
                        && expectedStart.toString().equals(stored.fromDate()))
                    && (expectedEnd == null && deadline == Long.MAX_VALUE
                        || Duration.between(stored.fetchedAt(), requestedAt).compareTo(BOUNDED_INVESTOR_FLOW_AGE) <= 0)) return stored;
            } catch (Exception ignored) {}
        }

        try {
            if (deadline != Long.MAX_VALUE && KisRestThrottle.remaining(deadline) <= TimeUnit.SECONDS.toNanos(4)) return null;
            String url = KIS_BASE + "/uapi/domestic-stock/v1/quotations/inquire-investor"
                + "?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=" + stockCode;
            JsonNode root = marketRead(url, "FHKST01010900", deadline);
            if (root == null) return null;
            if (!root.path("rt_cd").isTextual() || !"0".equals(root.path("rt_cd").asText())) return null;
            JsonNode outputArr = root.path("output");
            if (!outputArr.isArray() || outputArr.isEmpty() || outputArr.size() > 100) return null;
            var datedRows = new TreeMap<LocalDate, JsonNode>();
            LocalDate today = LocalDate.now(KST);
            for (JsonNode row : outputArr) {
                JsonNode dateNode = row.path("stck_bsop_date");
                if (!dateNode.isTextual() || !dateNode.asText().matches("[0-9]{8}")) return null;
                LocalDate date = LocalDate.parse(dateNode.asText(), DateTimeFormatter.BASIC_ISO_DATE);
                if (date.isAfter(today) || !KoreanMarketCalendar.isTradingDay(date)
                    || datedRows.putIfAbsent(date, row) != null) return null;
            }
            // Only dates in the requested completed window can supply evidence. Valid newer dates may be provisional.
            var eligibleRows = expectedEnd == null ? datedRows
                : datedRows.headMap(expectedEnd, true).tailMap(expectedStart, true);
            if (eligibleRows.size() < days) return null;

            long foreignTotal = 0;
            long institutionTotal = 0;
            long individualTotal = 0;
            int count = 0;
            LocalDate from = null;
            LocalDate to = eligibleRows.lastKey();
            for (var entry : eligibleRows.descendingMap().entrySet()) {
                var row = entry.getValue();
                Long foreign = strictInvestorQuantity(row.path("frgn_ntby_qty"));
                Long institution = strictInvestorQuantity(row.path("orgn_ntby_qty"));
                Long individual = strictInvestorQuantity(row.path("prsn_ntby_qty"));
                if (foreign == null || institution == null || individual == null) return null;
                if (count >= days) continue;
                foreignTotal = Math.addExact(foreignTotal, foreign);
                institutionTotal = Math.addExact(institutionTotal, institution);
                individualTotal = Math.addExact(individualTotal, individual);
                from = entry.getKey();
                count++;
            }

            KisRestThrottle.check(deadline);
            String verdict;
            if (foreignTotal > 0 && institutionTotal > 0) verdict = "\uC30D\uB04C\uC774 \uB9E4\uC218";
            else if (foreignTotal > 0) verdict = "\uC678\uAD6D\uC778 \uB9E4\uC218 \uC6B0\uC704";
            else if (institutionTotal > 0) verdict = "\uAE30\uAD00 \uB9E4\uC218 \uC6B0\uC704";
            else if (foreignTotal < 0 && institutionTotal < 0) verdict = "\uC30D\uB04C\uC774 \uB9E4\uB3C4";
            else verdict = "\uC911\uB9BD";

            InvestorFlowSnapshot snapshot = new InvestorFlowSnapshot(
                stockCode, foreignTotal, institutionTotal, individualTotal, count, verdict,
                from.toString(), to.toString(), Instant.now());
            cache.put(cacheKey, new CachedEntry(objectMapper.writeValueAsString(snapshot),
                Instant.now().plus(10, ChronoUnit.MINUTES)));
            return snapshot;
        } catch (Exception e) {
            // Exception URLs and response bodies may contain credentials; publish no raw message.
            log.warn("[KIS] structured investor flow unavailable ({})", stockCode);
            return null;
        }
    }

    private static Long strictInvestorQuantity(JsonNode node) {
        if (node == null || !node.isTextual() && !node.isIntegralNumber()) return null;
        String value = node.asText().trim();
        if (!value.matches("[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)")) return null;
        try { return Long.valueOf(value.replace(",", "")); }
        catch (NumberFormatException ignored) { return null; }
    }

    public List<ConditionCandidate> fetchDoubleNetBuyCandidates(int limit, int days) {
        return fetchDoubleNetBuySnapshot(limit, days).rows();
    }

    public SourceBatch<ConditionCandidate> fetchDoubleNetBuySnapshot(int limit, int days) {
        return fetchDoubleNetBuySnapshot(limit, days, Instant.now(), System.nanoTime() + TimeUnit.SECONDS.toNanos(30));
    }

    List<ConditionCandidate> fetchDoubleNetBuyCandidates(int limit, int days, Instant asOf, long deadline) {
        return fetchDoubleNetBuySnapshot(limit, days, asOf, deadline).rows();
    }

    SourceBatch<ConditionCandidate> fetchDoubleNetBuySnapshot(int limit, int days, Instant asOf, long deadline) {
        if (!isAvailable() || limit <= 0 || days <= 0 || days > 30 || rankingDeadlineReached(deadline))
            return SourceBatch.unavailable();
        // Never treat a missing ranking, flow or quote as a confirmed rejection.
        LocalDate expectedEnd = latestCompletedInvestorFlowDate(asOf);
        if (expectedEnd == null) return SourceBatch.unavailable();
        var sources = List.of(fetchForeignNetBuyRankingSnapshot(Math.max(limit * 3, 15), deadline),
            fetchRealtimeVolumeRankingSnapshot(Math.max(limit * 3, 15), deadline),
            fetchRealtimeGainersRankingSnapshot(Math.max(limit * 2, 10), deadline));
        boolean ranked = sources.stream().allMatch(batch -> batch.complete() && batch.fetchedAt() != null && !batch.rows().isEmpty());
        LinkedHashMap<String, RankedStock> seedMap = new LinkedHashMap<>();
        for (var source : sources) {
            for (RankedStock stock : source.rows()) seedMap.putIfAbsent(stock.code(), stock);
        }
        if (seedMap.isEmpty()) {
            for (String code : DEFAULT_CONDITION_SEED_CODES) {
                seedMap.putIfAbsent(code, new RankedStock(
                    DEFAULT_CONDITION_SEED_NAMES.getOrDefault(code, ""),
                    code,
                    "",
                    "",
                    "",
                    0L
                ));
            }
        }

        List<ConditionCandidate> candidates = new ArrayList<>();
        int inspected = 0, measured = 0, doubleBuys = 0;
        for (RankedStock stock : seedMap.values()) {
            // 수급 합계로 정렬하기 전에 limit에서 중단하지 않는다. 외부 호출은 최대 60종목으로 제한한다.
            if (inspected >= 60 || rankingDeadlineReached(deadline)) break;
            inspected++;
            // KisRestThrottle already spaces all KIS request starts, including the bounded client.
            InvestorFlowSnapshot flow = fetchInvestorFlowSnapshot(stock.code(), days, expectedEnd, deadline);
            if (flow == null) continue;
            measured++;
            if (!flow.doubleBuy()) continue;
            doubleBuys++;

            Map<String, String> price = fetchCurrentPrice(stock.code(), deadline);
            String currentPrice = firstNonBlank(price.get("currentPrice"), price.get("\uD604\uC7AC\uAC00"));
            if (!isPositivePrice(currentPrice)) continue;
            String changeRate = firstNonBlank(price.get("changeRate"), firstNonBlank(price.get("\uB4F1\uB77D\uB960"), stock.changeRate()));
            String name = firstNonBlank(
                price.get("name"),
                firstNonBlank(
                    price.get("\uC885\uBAA9\uBA85"),
                    firstNonBlank(stock.name(), DEFAULT_CONDITION_SEED_NAMES.getOrDefault(stock.code(), ""))
                )
            );
            if (name.isBlank()) name = stock.code();
            long totalSmartNet = flow.foreignNet() + flow.institutionNet();
            String reason = "\uC678\uAD6D\uC778 " + formatSigned(flow.foreignNet())
                + " / \uAE30\uAD00 " + formatSigned(flow.institutionNet())
                + " " + flow.days() + "\uC77C \uD569\uC0B0 \uC30D\uB04C\uC774 \uB9E4\uC218";

            candidates.add(new ConditionCandidate(
                name,
                stock.code(),
                currentPrice,
                changeRate,
                flow.foreignNet(),
                flow.institutionNet(),
                flow.individualNet(),
                totalSmartNet,
                "KIS OpenAPI",
                reason
            ));
        }

        boolean complete = ranked && inspected == Math.min(60, seedMap.size()) && inspected == measured
            && doubleBuys == candidates.size() && !rankingDeadlineReached(deadline);
        log.info("[KIS] double-buy end={} days={} pool={} inspected={} measured={} doubleBuys={} priced={} complete={}",
            expectedEnd, days, seedMap.size(), inspected, measured, doubleBuys, candidates.size(), complete);
        candidates.sort(Comparator.comparingLong(ConditionCandidate::totalSmartNet).reversed());
        return new SourceBatch<>(candidates.subList(0, Math.min(limit, candidates.size())), Instant.now(), complete);
    }

    private List<RankedStock> fetchRankingStocks(String cacheKey, String trId, String path, String marketDiv,
                                                int limit, boolean sortByChange, Duration ttl) {
        return fetchRankingSnapshot(cacheKey, trId, path, marketDiv, limit, sortByChange, ttl, false, Long.MAX_VALUE).rows();
    }

    private SourceBatch<RankedStock> fetchRankingSnapshot(String cacheKey, String trId, String path, String marketDiv,
            int limit, boolean sortByChange, Duration ttl, boolean turnover, long deadlineNanos) {
        if (!isAvailable() || limit <= 0 || rankingDeadlineReached(deadlineNanos)) return SourceBatch.unavailable();
        int resultLimit = Math.min(limit, 100);

        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) {
            try {
                List<RankedStock> rows = objectMapper.readValue(cached.data(),
                    objectMapper.getTypeFactory().constructCollectionType(List.class, RankedStock.class));
                return rankingDeadlineReached(deadlineNanos) ? SourceBatch.unavailable()
                    : new SourceBatch<>(rows, cached.expiry().minus(ttl), true);
            } catch (Exception ignored) {}
        }

        try {
            String domesticMarketDiv = "0".equals(marketDiv) ? "J" : marketDiv;
            boolean fluctuation = path.endsWith("/fluctuation");
            String url = fluctuation ? KIS_BASE + path
                + "?FID_COND_MRKT_DIV_CODE=" + domesticMarketDiv
                + "&FID_COND_SCR_DIV_CODE=20170"
                + "&FID_INPUT_ISCD=0000&FID_RANK_SORT_CLS_CODE=0"
                + "&FID_INPUT_CNT_1=" + resultLimit
                + "&FID_PRC_CLS_CODE=0&FID_INPUT_PRICE_1=&FID_INPUT_PRICE_2="
                + "&FID_VOL_CNT=&FID_TRGT_CLS_CODE=0&FID_TRGT_EXLS_CLS_CODE=0"
                + "&FID_DIV_CLS_CODE=0&FID_RSFL_RATE1=&FID_RSFL_RATE2="
                : KIS_BASE + path
                + "?FID_COND_MRKT_DIV_CODE=" + domesticMarketDiv
                + "&FID_COND_SCR_DIV_CODE=20171"
                + "&FID_INPUT_ISCD=0000"
                + "&FID_DIV_CLS_CODE=0"
                + "&FID_BLNG_CLS_CODE=" + (turnover ? "3" : "0")
                + "&FID_TRGT_CLS_CODE=111111111"
                + "&FID_TRGT_EXLS_CLS_CODE=000000000"
                + "&FID_INPUT_PRICE_1=0"
                + "&FID_INPUT_PRICE_2=0"
                + "&FID_VOL_CNT=0"
                + "&FID_INPUT_DATE_1=";

            JsonNode root = marketRead(url, trId, deadlineNanos);
            if (root == null) return SourceBatch.unavailable();
            JsonNode output = root.path("output");
            if (!output.isArray()) return SourceBatch.unavailable();

            List<RankedStock> stocks = new ArrayList<>();
            boolean complete = true;
            for (JsonNode item : output) {
                String name = item.path("hts_kor_isnm").asText("");
                String code = item.path(fluctuation ? "stck_shrn_iscd" : "mksc_shrn_iscd").asText("");
                if (StockUniverseFilters.isMixedCodeProduct(name, code)) continue;
                if (name.isBlank() || !StockUniverseFilters.isKrxStockCode(code) || !isPositivePrice(item.path("stck_prpr").asText(""))) {
                    complete = false;
                    continue;
                }
                if (!isRankingChange(item)) complete = false;
                stocks.add(new RankedStock(
                    name,
                    code,
                    item.path("stck_prpr").asText(""),
                    item.path("prdy_ctrt").asText(""),
                    item.path("acml_vol").asText(""),
                    0L
                ));
            }

            if (sortByChange) {
                stocks.sort(Comparator.comparingDouble((RankedStock stock) -> parseRate(stock.changeRate())).reversed());
            }
            if (stocks.size() > resultLimit) stocks = new ArrayList<>(stocks.subList(0, resultLimit));

            if (rankingDeadlineReached(deadlineNanos)) return SourceBatch.unavailable();
            Instant fetchedAt = Instant.now();
            if (complete) cache.put(cacheKey, new CachedEntry(objectMapper.writeValueAsString(stocks), fetchedAt.plus(ttl)));
            return new SourceBatch<>(stocks, fetchedAt, complete);
        } catch (Exception e) {
            log.warn("[KIS] structured ranking unavailable ({})", cacheKey);
            return SourceBatch.unavailable();
        }
    }

    // All ranking, investor and price requests share the same throttle and original scan deadline.
    // Keep a two-second connect/read reserve for the short client, including after a retry.
    private JsonNode marketRead(String url, String trId, long deadline) {
        boolean bounded = deadline != Long.MAX_VALUE;
        long startBy = bounded ? deadline - TimeUnit.SECONDS.toNanos(2) : deadline;
        RestTemplate client = bounded ? extendedRestTemplate : restTemplate;
        if (rankingDeadlineReached(startBy)) return null;
        return marketRead(url, trId, deadline, client, getAccessToken(client, startBy), 1_048_576);
    }

    private JsonNode marketRead(String url, String trId, long deadline, RestTemplate client, String token, int maxChars) {
        boolean bounded = deadline != Long.MAX_VALUE;
        long startBy = bounded ? deadline - TimeUnit.SECONDS.toNanos(2) : deadline;
        int attempts = bounded ? 2 : MAX_RETRIES;
        boolean refreshed = false;
        for (int attempt = 1; attempt <= attempts && token != null; attempt++) {
            if (rankingDeadlineReached(startBy)) return null;
            int status;
            String body;
            try {
                var response = exchange(client, url, HttpMethod.GET, new HttpEntity<>(buildHeaders(trId, token)), startBy);
                status = response.getStatusCode().value();
                body = response.getBody();
            } catch (org.springframework.web.client.HttpStatusCodeException http) {
                status = http.getStatusCode().value();
                body = http.getResponseBodyAsString();
            } catch (org.springframework.web.client.ResourceAccessException transport) {
                status = 0;
                body = null;
            }
            if (rankingDeadlineReached(deadline)) return null;
            JsonNode result = null;
            if (body != null && body.length() <= maxChars) {
                try { result = objectMapper.readTree(body); }
                catch (com.fasterxml.jackson.core.JsonProcessingException ignored) { /* never log raw bodies */ }
            }
            if (status >= 200 && status < 300 && result != null && "0".equals(result.path("rt_cd").asText())) {
                if (attempt > 1) log.info("[KIS] read recovered tr={} attempt={}", trId, attempt);
                return result;
            }
            String code = result == null ? "" : result.path("msg_cd").asText("");
            if (!code.matches("[A-Z]{3}[0-9]{5}")) code = "UNKNOWN";
            // Only the saved-condition endpoint treats this KIS code as a measured empty set.
            if (status == 200 && "HHKST03900400".equals(trId) && "MCA05918".equals(code)) return result;
            log.warn("[KIS] read failed tr={} http={} code={} attempt={}", trId, status, code, attempt);
            if ("EGW00123".equals(code) || "EGW00121".equals(code)) {
                if (refreshed || attempt == attempts || rankingDeadlineReached(startBy)) return null;
                token = replaceRejected(token, client, startBy);
                refreshed = true;
                continue;
            }
            boolean transientFailure = "EGW00201".equals(code) || status == 429 || status == 0
                || (status >= 500 && status <= 504 && "UNKNOWN".equals(code));
            if (!transientFailure || attempt == attempts || refreshed
                || KisRestThrottle.remaining(startBy) <= TimeUnit.MILLISECONDS.toNanos(BASE_BACKOFF_MS * attempt)) return null;
            sleepBackoff(attempt);
        }
        return null;
    }

    private static boolean rankingDeadlineReached(long deadlineNanos) {
        return deadlineNanos != Long.MAX_VALUE && (Thread.currentThread().isInterrupted()
            || KisRestThrottle.remaining(deadlineNanos) <= 0);
    }

    private static boolean isRankingChange(JsonNode item) {
        return item.path("prdy_ctrt").asText("").trim().matches("[+-]?[0-9]+(?:\\.[0-9]+)?%?");
    }

    private String fetchRanking(String cacheKey, String trId, String path, String marketDiv, String title, boolean sortByChange) {
        if (!isAvailable()) return "";

        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) return cached.data();

        try {
            String domesticMarketDiv = "0".equals(marketDiv) ? "J" : marketDiv;
            String url = KIS_BASE + path
                + "?FID_COND_MRKT_DIV_CODE=" + domesticMarketDiv
                + "&FID_COND_SCR_DIV_CODE=20171"
                + "&FID_INPUT_ISCD=0000"
                + "&FID_DIV_CLS_CODE=0"
                + "&FID_BLNG_CLS_CODE=0"
                + "&FID_TRGT_CLS_CODE=111111111"
                + "&FID_TRGT_EXLS_CLS_CODE=000000000"
                + "&FID_INPUT_PRICE_1=0"
                + "&FID_INPUT_PRICE_2=0"
                + "&FID_VOL_CNT=0"
                + "&FID_INPUT_DATE_1=";

            HttpHeaders headers = buildHeaders(trId);
            ResponseEntity<String> resp = exchange(restTemplate, url, HttpMethod.GET, new HttpEntity<>(headers));
            if (!resp.getStatusCode().is2xxSuccessful() || resp.getBody() == null) return "";

            JsonNode root = objectMapper.readTree(resp.getBody());
            JsonNode output = root.path("output");
            if (!output.isArray()) return "";

            StringBuilder sb = new StringBuilder();
            sb.append("\n").append(title).append("\n");
            sb.append("⚠️ 출처: 한국투자증권 OpenAPI (거래소 공식 데이터)\n");

            int count = 0;
            for (JsonNode item : output) {
                if (count >= 20) break;
                String name = item.path("hts_kor_isnm").asText("");
                String code = item.path("mksc_shrn_iscd").asText("");
                String price = item.path("stck_prpr").asText("");
                String change = item.path("prdy_ctrt").asText("");
                String volume = item.path("acml_vol").asText("");

                if (name.isEmpty()) continue;
                sb.append(String.format("  %2d. %s(%s) %s원 (%s%%) 거래량: %s\n",
                    count + 1, name, code, formatPrice(price), change, formatVolume(volume)));
                count++;
            }

            String result = sb.toString();
            cache.put(cacheKey, new CachedEntry(result, Instant.now().plus(10, ChronoUnit.MINUTES)));
            return result;
        } catch (Exception e) {
            log.warn("[KIS] {} 순위 조회 실패: {}", title, e.getMessage());
            return "";
        }
    }

    /**
     * 🔥 전체 시장 순위 데이터 통합 — 모든 분석 모드에 주입
     */
    public String fetchAllRankings() {
        if (!isAvailable()) return "";

        String cacheKey = "kis_all_rankings";
        CachedEntry cached = cache.get(cacheKey);
        if (cached != null && cached.isValid()) return cached.data();

        StringBuilder sb = new StringBuilder();
        sb.append("\n\n══════════════════════════════════════════\n");
        sb.append("📡 KIS 실시간 시장 데이터 (한국투자증권 OpenAPI)\n");
        sb.append("══════════════════════════════════════════\n");

        // 시장 지수
        String indices = fetchMarketIndices();
        if (!indices.isEmpty()) sb.append(indices);

        // 등락률 상위 TOP 20 — 당일 급등주 후보 풀 확장
        String gainersRank = fetchGainersRanking();
        if (!gainersRank.isEmpty()) sb.append(gainersRank);

        // 거래량 순위
        String volumeRank = fetchVolumeRanking();
        if (!volumeRank.isEmpty()) sb.append(volumeRank);

        // Monetary participation is a separate source; do not label it as share-volume rank.
        var turnover = fetchRealtimeTurnoverRankingStocks(30);
        if (!turnover.isEmpty()) {
            sb.append("\n[거래대금 상위 후보 — KIS 거래금액순]\n");
            for (var stock : turnover) sb.append(stock.name()).append(" (").append(stock.code())
                .append(") 현재가 ").append(stock.currentPrice()).append("원, 등락률 ")
                .append(stock.changeRate()).append("%\n");
        }
        // 외국인 순매수
        String foreignRank = fetchForeignNetBuyRanking();
        if (!foreignRank.isEmpty()) sb.append(foreignRank);

        sb.append("══════════════════════════════════════════\n");

        String result = sb.toString();
        if (result.length() > 100) { // 실제 데이터가 있는 경우만 캐시
            cache.put(cacheKey, new CachedEntry(result, Instant.now().plus(10, ChronoUnit.MINUTES)));
        }
        return result;
    }

    // ══════════════════════════════════════════════════
    // 유틸리티
    // ══════════════════════════════════════════════════

    private long parseLong(String s) {
        try { return Long.parseLong(s.replace(",", "").trim()); }
        catch (Exception e) { return 0; }
    }

    private static boolean isPositivePrice(String raw) {
        if (raw == null || !raw.trim().matches("(?:\\d+|\\d{1,3}(?:,\\d{3})+)")) return false;
        try { return Long.parseLong(raw.replace(",", "").trim()) > 0; }
        catch (NumberFormatException e) { return false; }
    }

    private double parseRate(String s) {
        try {
            return Double.parseDouble(s.replace("%", "").replace("+", "").replace(",", "").trim());
        } catch (Exception e) {
            return 0;
        }
    }

    private String firstNonBlank(String first, String second) {
        if (first != null && !first.isBlank()) return first;
        return second == null ? "" : second;
    }

    private String formatSigned(long value) {
        return NumberFormat.getInstance(Locale.KOREA).format(value);
    }

    private String formatPrice(String raw) {
        if (raw == null || raw.isBlank()) return "?";
        try {
            long val = Long.parseLong(raw.replace(",", "").trim());
            return NumberFormat.getInstance(Locale.KOREA).format(val);
        } catch (Exception e) { return raw; }
    }

    private String formatVolume(String raw) {
        if (raw == null || raw.isBlank()) return "?";
        try {
            long val = Long.parseLong(raw.replace(",", "").trim());
            if (val >= 1_000_000) return String.format("%.1f백만주", val / 1_000_000.0);
            if (val >= 10_000) return String.format("%.1f만주", val / 10_000.0);
            return NumberFormat.getInstance(Locale.KOREA).format(val) + "주";
        } catch (Exception e) { return raw; }
    }

    private String formatBillion(String raw) {
        if (raw == null || raw.isBlank()) return "?";
        try {
            long val = Long.parseLong(raw.replace(",", "").trim());
            if (val >= 1_000_000_000_000L) return String.format("%.1f조원", val / 1_000_000_000_000.0);
            if (val >= 100_000_000L) return String.format("%.0f억원", val / 100_000_000.0);
            return NumberFormat.getInstance(Locale.KOREA).format(val) + "원";
        } catch (Exception e) { return raw; }
    }
}
