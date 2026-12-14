package com.bitman.justbuy.ai.agent;

import com.bitman.justbuy.config.AiProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestTemplate;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class GrokResponsesContractTest {
    private static final String ENDPOINT = "https://api.x.ai/v1/responses";
    private static final String ANSWER = """
        {"status":"completed","error":null,"incomplete_details":null,
         "output":[{"type":"message","status":"completed","role":"assistant",
          "content":[{"type":"output_text","text":"Fixture answer"}]}]}
        """;

    private final ObjectMapper mapper = new ObjectMapper();
    private final RestTemplate rest = mock(RestTemplate.class);
    private final GrokAgent agent = new GrokAgent(new AiProperties("", " fixture "), rest, mapper);

    @ParameterizedTest
    @CsvSource({"BREAKOUT,0", "FLOW_LEADER,1", "REVERSAL_EDGE,2", "CATALYST_BURST,2", "분석해줘,2"})
    void sendsOnlyTheSelectedToolsWithoutStoringResponses(String mode, int count) throws Exception {
        when(rest.exchange(anyString(), any(), any(), eq(String.class))).thenReturn(ResponseEntity.ok(ANSWER));
        assertThat(agent.analyzeForMode("system", "question", mode).status()).isEqualTo("success");

        var captured = ArgumentCaptor.forClass(HttpEntity.class);
        verify(rest).exchange(eq(ENDPOINT), eq(HttpMethod.POST), captured.capture(), eq(String.class));
        verifyNoMoreInteractions(rest);
        assertThat(captured.getValue().getHeaders().getFirst("Authorization")).isEqualTo("Bearer fixture");
        var body = mapper.readTree((String) captured.getValue().getBody());
        assertThat(body.path("model").asText()).isEqualTo(count == 0 ? GrokAgent.CRITIQUE_MODEL : GrokAgent.ANALYSIS_MODEL);
        assertThat(body.path("store").isBoolean()).isTrue();
        assertThat(body.path("store").asBoolean()).isFalse();
        assertThat(body.path("max_output_tokens").asInt()).isEqualTo(4096);
        assertThat(body.path("tools").size()).isEqualTo(count);
        if (count > 0) {
            var web = body.at("/tools/0");
            assertThat(web.path("type").asText()).isEqualTo("web_search");
            assertThat(web.has("allowed_domains")).isFalse();
            var domains = web.at("/filters/allowed_domains");
            assertThat(domains.size()).isEqualTo(5);
            assertThat(domains.toString()).contains("krx.co.kr", "dart.fss.or.kr");
        }
        if (count == 2) {
            assertThat(body.at("/tools/1/type").asText()).isEqualTo("x_search");
            assertThat(body.at("/tools/1/from_date").asText()).matches("[0-9]{4}-[0-9]{2}-[0-9]{2}");
        }
    }

    @Test
    void xSearchDoesNotAskForFuturePostsDuringTheKoreanPremarket() {
        assertThat(GrokAgent.xSearchFromDate(Instant.parse("2026-12-13T23:50:00Z")).toString()).isEqualTo("2026-12-13");
        assertThat(GrokAgent.xSearchFromDate(Instant.parse("2026-12-14T00:00:00Z")).toString()).isEqualTo("2026-12-14");
    }

    @ParameterizedTest
    @CsvSource({
        "401,redacted,invalid_api_key", "403,team_blocked,team_blocked", "403,private_marker,access_denied",
        "429,private_marker,rate_limit_exceeded", "429,insufficient_quota,insufficient_quota",
        "429,credit_balance_exhausted,credit_balance_exhausted", "503,private_marker,provider_error",
    })
    void reportsOnlyAnAllowlistedCauseAndNeverRetries(int status, String providerCode, String expected) throws Exception {
        byte[] payload = mapper.writeValueAsBytes(Map.of("error", Map.of("code", providerCode, "message", "private details")));
        var failure = new RestClientResponseException("private details", status, "private", new HttpHeaders(),
            payload, StandardCharsets.UTF_8);
        when(rest.exchange(anyString(), any(), any(), eq(String.class))).thenThrow(failure);

        var result = agent.analyze("system", "question");
        assertThat(result.status()).isEqualTo("error");
        assertThat(result.error()).isEqualTo("HTTP " + status + " " + expected);
        assertThat(result.content()).isEmpty();
        verify(rest).exchange(eq(ENDPOINT), eq(HttpMethod.POST), any(), eq(String.class));
        verifyNoMoreInteractions(rest);
    }

    @ParameterizedTest
    @ValueSource(strings = {"error", "truncated", "tool_failed", "refused", "unknown_status"})
    void noPartialTextOrUntrustedDiagnosticsArePublished(String issue) throws Exception {
        var root = (com.fasterxml.jackson.databind.node.ObjectNode) mapper.readTree(ANSWER);
        root.putObject("usage").put("input_tokens", 17).put("output_tokens", 23);
        switch (issue) {
            case "error" -> root.putObject("error").put("message", "private details");
            case "truncated" -> root.putObject("incomplete_details").put("reason", "max_output_tokens");
            case "tool_failed" -> root.withArray("output").addObject().put("type", "web_search_call").put("status", "failed");
            case "refused" -> ((com.fasterxml.jackson.databind.node.ArrayNode) root.at("/output/0/content"))
                .addObject().put("type", "refusal").put("refusal", "private details");
            default -> root.put("status", "private details");
        }
        when(rest.exchange(anyString(), any(), any(), eq(String.class))).thenReturn(ResponseEntity.ok(root.toString()));

        var result = agent.analyze("system", "question");
        assertThat(result.status()).isEqualTo("error");
        assertThat(result.content()).isEmpty();
        assertThat(result.error()).doesNotContain("private details", "Fixture answer");
        assertThat(result.totalTokens()).isEqualTo(40);
        if (issue.equals("truncated")) assertThat(result.error()).contains("max_output_tokens");
    }
}
