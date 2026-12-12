package com.bitman.justbuy.service;

import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.bitman.justbuy.util.StockUniverseFilters;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.LocalDate;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Supplies candidate codes only. The keyword search verifies the requested conditions independently. */
@Service
public class KeywordPullbackCandidateSource {
    private static final int LIMIT = 24;
    private static final Duration REQUEST_TIMEOUT = Duration.ofMillis(2500);
    private static final Set<String> MARKETS = Set.of("KOSPI", "KOSDAQ");
    private static final Map<String, Object> STRATEGY = Map.of(
        "title", "급등 후 눌림목 반등 후보",
        "when", Map.of("f", "surge_pullback_rebound", "op", "==", "v", 1),
        "rank_by", Map.of("f", "quality_score", "desc", true),
        "top_n", LIMIT,
        "guard", Map.of("exclude_risk", List.of()));

    private final ObjectMapper mapper;
    private final String screenUrl;
    private final HttpClient client;

    public KeywordPullbackCandidateSource(ObjectMapper mapper,
                                          @Value("${bitman.engine.url:http://127.0.0.1:8090}") String engineUrl) {
        this.mapper = mapper;
        this.screenUrl = engineUrl.replaceAll("/+$", "") + "/engine/screen";
        this.client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(1)).build();
    }

    public List<String> candidates(LocalDate completedSession) {
        if (completedSession == null || !KoreanMarketCalendar.isTradingDay(completedSession)) return List.of();
        String session = completedSession.toString();
        try {
            String body = mapper.writeValueAsString(Map.of("strategy", STRATEGY, "as_of", session, "record", false));
            var request = HttpRequest.newBuilder(URI.create(screenUrl))
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .timeout(REQUEST_TIMEOUT)
                .POST(HttpRequest.BodyPublishers.ofString(body))
                .build();
            var pending = client.sendAsync(request, HttpResponse.BodyHandlers.ofString());
            try {
                var response = pending.get(REQUEST_TIMEOUT.toMillis(), TimeUnit.MILLISECONDS);
                return response.statusCode() == 200 ? publishedCodes(mapper.readTree(response.body()), session) : List.of();
            } catch (TimeoutException timeout) {
                pending.cancel(true);
                return List.of();
            } catch (InterruptedException interrupted) {
                pending.cancel(true);
                Thread.currentThread().interrupt();
                return List.of();
            }
        } catch (IOException | ExecutionException | IllegalArgumentException unavailable) {
            return List.of();
        }
    }

    private static List<String> publishedCodes(JsonNode root, String session) {
        if (root == null || !session.equals(root.path("as_of").textValue())) return List.of();
        JsonNode rows = root.path("results");
        if (!rows.isArray()) return List.of();
        var codes = new LinkedHashSet<String>();
        for (JsonNode row : rows) {
            String code = row.path("code").textValue();
            if (code != null && code.endsWith("0") && "PUBLISHED".equals(row.path("stage").textValue())
                && MARKETS.contains(row.path("market").asText())
                && StockUniverseFilters.isKoreanSpotEquity(row.path("name").textValue(), code)) {
                codes.add(code);
                if (codes.size() == LIMIT) break;
            }
        }
        return List.copyOf(codes);
    }
}
