package com.bitman.justbuy.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;

class KeywordPullbackCandidateSourceTest {
    private static final LocalDate SESSION = LocalDate.of(2026, 12, 11);
    private final ObjectMapper mapper = new ObjectMapper();
    private final AtomicInteger requests = new AtomicInteger();
    private final AtomicReference<JsonNode> payload = new AtomicReference<>();
    private final AtomicReference<String> method = new AtomicReference<>();
    private int status = 200;
    private String body;
    private HttpServer server;
    private KeywordPullbackCandidateSource source;

    @BeforeEach
    void startEngineStub() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/engine/screen", exchange -> {
            try (exchange) {
                requests.incrementAndGet();
                method.set(exchange.getRequestMethod());
                payload.set(mapper.readTree(exchange.getRequestBody()));
                byte[] response = body.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(status, response.length);
                exchange.getResponseBody().write(response);
            }
        });
        server.start();
        source = new KeywordPullbackCandidateSource(mapper, "http://127.0.0.1:" + server.getAddress().getPort() + "/");
    }

    @AfterEach
    void stopEngineStub() {
        if (server != null) server.stop(0);
    }

    @Test
    void requestsTheFixedDateScopedScreenAndUsesOnlyPublishedOrdinaryStocks() {
        body = """
            {"as_of":"2026-12-11","results":[
              {"code":"005930","name":"삼성전자","market":"KOSPI","stage":"PUBLISHED"},
              {"code":"005935","name":"삼성전자우","market":"KOSPI","stage":"PUBLISHED"},
              {"code":"247540","name":"에코프로비엠","market":"KOSDAQ","stage":"PUBLISHED"},
              {"code":"005930","name":"삼성전자","market":"KOSPI","stage":"PUBLISHED"},
              {"code":"000660","name":"SK하이닉스","market":"KOSPI","stage":"GUARD_EXCLUDED"},
              {"code":"069500","name":"KODEX 200","market":"KOSPI","stage":"PUBLISHED"},
              {"code":"123456","name":"예시기업","market":"KONEX","stage":"PUBLISHED"},
              {"code":123456,"name":"예시기업","market":"KOSPI","stage":"PUBLISHED"},
              {"code":"12345A","name":"예시기업","market":"KOSPI","stage":"PUBLISHED"},
              {"code":"035720","name":"카카오","market":"KOSPI"}
            ],"excluded":[{"code":"000270","name":"기아","market":"KOSPI","stage":"PUBLISHED"}]}
            """;

        assertThat(source.candidates(SESSION)).containsExactly("005930", "247540");
        assertThat(method.get()).isEqualTo("POST");
        assertThat(payload.get().path("as_of").textValue()).isEqualTo(SESSION.toString());
        assertThat(payload.get().path("record").isBoolean()).isTrue();
        assertThat(payload.get().path("record").booleanValue()).isFalse();
        assertThat(payload.get().at("/strategy/top_n").intValue()).isEqualTo(24);
        assertThat(payload.get().at("/strategy/when/f").textValue()).isEqualTo("surge_pullback_rebound");
        assertThat(payload.get().at("/strategy/when/op").textValue()).isEqualTo("==");
        assertThat(payload.get().at("/strategy/when/v").intValue()).isEqualTo(1);
        assertThat(payload.get().at("/strategy/guard/exclude_risk").isArray()).isTrue();
    }

    @Test
    void rejectsAResolvedEarlierDateAndUnavailableOrMalformedResponses() {
        body = """
            {"as_of":"2026-12-10","results":[{"code":"005930","name":"삼성전자","market":"KOSPI","stage":"PUBLISHED"}]}
            """;
        assertThat(source.candidates(SESSION)).isEmpty();

        body = "not json";
        assertThat(source.candidates(SESSION)).isEmpty();

        status = 503;
        body = """
            {"as_of":"2026-12-11","results":[{"code":"005930","name":"삼성전자","market":"KOSPI","stage":"PUBLISHED"}]}
            """;
        assertThat(source.candidates(SESSION)).isEmpty();
        assertThat(requests.get()).isEqualTo(3);
    }

    @Test
    void doesNotCallTheEngineWithoutATradingSession() {
        assertThat(source.candidates(null)).isEmpty();
        assertThat(source.candidates(SESSION.plusDays(1))).isEmpty();
        assertThat(requests.get()).isZero();
    }
}
