package com.bitman.justbuy.ai.agent;

import com.bitman.justbuy.config.AiProperties;
import com.bitman.justbuy.dto.AgentResult;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.*;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestTemplate;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * xAI Grok 에이전트.
 * /v1/responses 엔드포인트 사용, 모드별로 검색 툴 활성화 정책을 차별화.
 * 담당: L3 Capital Flow + L5 Derivatives + SNS/X 실시간 센티먼트
 *
 * v2.8.3 토큰 절감 (2026-04-25):
 *  - 모드별 SearchPolicy 도입 (NONE/WEB_ONLY/BOTH)
 *  - KIS 데이터로 충분한 모드(BREAKOUT)는 검색 비활성
 *  - X검색은 센티먼트 활용 모드(REVERSAL_EDGE/CATALYST_BURST)에서만 사용
 */
@Component
public class GrokAgent implements AiAgent {

    private static final String BASE_URL = "https://api.x.ai/v1";
    // R1 분석용: 내부 멀티에이전트 협업 모델 (웹/X 검색 포함)
    static final String ANALYSIS_MODEL = "grok-4.20-multi-agent-0309";
    // Existing xAI alias. Keep the deployed model selection, including any provider-side redirects.
    static final String CRITIQUE_MODEL = "grok-4-1-fast-reasoning";

    // 한국 금융 신뢰 도메인 — Grok API 최대 5개 제한
    private static final List<String> ALLOWED_DOMAINS = List.of(
        "krx.co.kr",
        "finance.naver.com",
        "dart.fss.or.kr",
        "hankyung.com",
        "mk.co.kr"
    );

    /** 모드별 검색 정책 — 토큰 폭발 방지 */
    public enum SearchPolicy { NONE, WEB_ONLY, BOTH }

    /**
     * 모드별 검색 정책 매핑.
     *  - BREAKOUT: KIS 실시간 시세·거래량으로 충분 → 검색 OFF
     *  - FLOW_LEADER: 외국인/기관 수급 검색 필요, X센티먼트는 불필요 → web_search ONLY
     *  - CATALYST_BURST: 실시간 뉴스/공시 + 사회반응 둘 다 필요 → BOTH
     *  - REVERSAL_EDGE: X피드 센티먼트가 핵심 → BOTH
     */
    private static final Map<String, SearchPolicy> MODE_SEARCH_POLICY = Map.of(
        "BREAKOUT",       SearchPolicy.NONE,
        "FLOW_LEADER",    SearchPolicy.WEB_ONLY,
        "CATALYST_BURST", SearchPolicy.BOTH,
        "REVERSAL_EDGE",  SearchPolicy.BOTH
    );

    private final AiProperties props;
    private final RestTemplate restTemplate;
    private final ObjectMapper mapper;

    public GrokAgent(AiProperties props, RestTemplate restTemplate, ObjectMapper mapper) {
        this.props = props;
        this.restTemplate = restTemplate;
        this.mapper = mapper;
    }

    @Override
    public String name() { return "grok"; }

    @Override
    public boolean isAvailable() {
        return props.grokApiKey() != null && !props.grokApiKey().isBlank();
    }

    /**
     * R1 분석용 (기본) — 웹검색 + X검색 활성화 (grok-4.20-multi-agent).
     * 모드 정보가 없는 일반 호출 경로. 토큰 폭발이 우려되는 경우 analyzeForMode 사용.
     */
    @Override
    public AgentResult analyze(String systemPrompt, String userMessage) {
        return callResponses(ANALYSIS_MODEL, systemPrompt, userMessage, SearchPolicy.BOTH);
    }

    /**
     * 모드별 검색 정책을 적용한 분석.
     *  - BREAKOUT 등 KIS 데이터가 충분한 모드는 검색 OFF
     *  - 나머지는 모드별 SearchPolicy 적용
     */
    public AgentResult analyzeForMode(String systemPrompt, String userMessage, String mode) {
        SearchPolicy policy = MODE_SEARCH_POLICY.getOrDefault(mode, SearchPolicy.BOTH);
        String model = (policy == SearchPolicy.NONE) ? CRITIQUE_MODEL : ANALYSIS_MODEL;
        return callResponses(model, systemPrompt, userMessage, policy);
    }

    /** R2 교차비판용 — 웹검색 없이 추론 */
    public AgentResult critique(String systemPrompt, String userMessage) {
        return callResponses(CRITIQUE_MODEL, systemPrompt, userMessage, SearchPolicy.NONE);
    }

    // x_search starts at 00:00 UTC. The Korean date would start in the future before 09:00 KST.
    static LocalDate xSearchFromDate(Instant instant) {
        return instant.atOffset(ZoneOffset.UTC).toLocalDate();
    }

    /**
     * xAI Responses API 호출.
     * SearchPolicy 에 따라 web_search / x_search 툴을 선택적으로 활성화.
     */
    private AgentResult callResponses(String model, String systemPrompt, String userMessage, SearchPolicy policy) {
        long start = System.currentTimeMillis();

        if (!isAvailable()) {
            return AgentResult.skipped(name(), "API key not configured");
        }

        var lease = ProviderCallLimiter.tryAcquire(name());
        if (lease == null) return AgentResult.error(name(), model, "Provider request capacity is busy", System.currentTimeMillis() - start);

        try {
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_JSON);
            headers.setBearerAuth(props.grokApiKey().strip());

            Map<String, Object> body = new LinkedHashMap<>();
            body.put("model", model);
            body.put("max_output_tokens", 4096);
            body.put("store", false);
            body.put("input", List.of(
                Map.of("role", "system", "content", systemPrompt),
                Map.of("role", "user", "content", userMessage)
            ));

            // 검색 툴 — SearchPolicy 에 따라 차별 활성
            //   NONE     : 검색 OFF (KIS 데이터로 충분, 토큰 폭발 방지)
            //   WEB_ONLY : 웹검색만 (외국인/기관 수급 등)
            //   BOTH     : 웹+X 검색 (실시간 뉴스+사회반응)
            if (policy != SearchPolicy.NONE) {
                List<Map<String, Object>> tools = new ArrayList<>();

                // 웹검색 — 한국 금융 신뢰 도메인 제한
                tools.add(Map.of(
                    "type", "web_search",
                    "filters", Map.of("allowed_domains", ALLOWED_DOMAINS)
                ));

                // X(트위터) 검색 — BOTH 모드에서만 활성 (센티먼트 활용 모드)
                if (policy == SearchPolicy.BOTH) {
                    tools.add(Map.of(
                        "type", "x_search",
                        "from_date", xSearchFromDate(Instant.now()).toString()
                    ));
                }

                body.put("tools", tools);
            }

            HttpEntity<String> request = new HttpEntity<>(mapper.writeValueAsString(body), headers);
            ResponseEntity<String> response = restTemplate.exchange(
                BASE_URL + "/responses", HttpMethod.POST, request, String.class);

            if (!response.getStatusCode().is2xxSuccessful()) {
                return httpFailure(response.getStatusCode().value(), response.getBody(), model, start);
            }
            return parseResponsesApiResult(response.getBody(), model, start);

        } catch (RestClientResponseException e) {
            return httpFailure(e.getStatusCode().value(), e.getResponseBodyAsString(), model, start);

        } catch (Exception e) {
            return AgentResult.error(name(), model, ProviderEndpointPolicy.failureReason(e), System.currentTimeMillis() - start);
        } finally {
            lease.close();
        }
    }

    // Expose a bounded diagnostic only. Never log or echo provider messages, request IDs or credentials.
    private AgentResult httpFailure(int status, String body, String model, long start) {
        String code = "";
        if (body != null && !body.isBlank()) {
            try {
                JsonNode root = mapper.readTree(body);
                code = root.path("error").path("code").asText(root.path("code").asText(""));
            } catch (com.fasterxml.jackson.core.JsonProcessingException ignored) {
                // A gateway may return plain text or HTML. The status is sufficient.
            }
        }
        String reason = switch (status) {
            case 401 -> "invalid_api_key";
            case 402 -> "payment_required";
            case 403, 429 -> switch (code) {
                case "team_blocked", "insufficient_quota", "credit_balance_exhausted" -> code;
                default -> status == 429 ? "rate_limit_exceeded" : "access_denied";
            };
            case 400, 422 -> "invalid_request";
            case 404 -> "not_found";
            case 408, 504 -> "timeout";
            default -> status >= 500 ? "provider_error" : "request_failed";
        };
        return AgentResult.error(name(), model, "HTTP " + status + " " + reason, System.currentTimeMillis() - start);
    }

    /**
     * xAI Responses API 응답 파싱.
     * 응답 구조: { output: [{ type: "message", content: [{ type: "output_text", text: "..." }] }],
     *              usage: { input_tokens, output_tokens } }
     */
    private AgentResult parseResponsesApiResult(String responseBody, String model, long start) throws Exception {
        if (responseBody == null || responseBody.isBlank()) {
            return AgentResult.error(name(), model, "Empty Grok response", System.currentTimeMillis() - start);
        }
        JsonNode root = mapper.readTree(responseBody);
        String returnedModel = root.path("model").asText("");
        String actualModel = returnedModel.matches("[a-zA-Z0-9._-]{1,96}") && returnedModel.contains("grok")
            ? returnedModel : model;
        int inputTokens = root.path("usage").path("input_tokens").asInt(root.path("usage").path("prompt_tokens").asInt(0));
        int outputTokens = root.path("usage").path("output_tokens").asInt(root.path("usage").path("completion_tokens").asInt(0));
        boolean responsesFormat = root.has("output");
        boolean complete = responsesFormat ? "completed".equals(root.path("status").asText())
            : "stop".equals(root.path("choices").path(0).path("finish_reason").asText())
                && (!root.has("status") || "completed".equals(root.path("status").asText()));
        if (root.hasNonNull("error") || root.hasNonNull("incomplete_details")) complete = false;
        StringBuilder content = new StringBuilder();
        var citations = new java.util.LinkedHashSet<String>();
        for (JsonNode item : root.path("output")) {
            if (item.hasNonNull("status") && !"completed".equals(item.path("status").asText())) complete = false;
            if (!"message".equals(item.path("type").asText())) continue;
            if (item.has("role") && !"assistant".equals(item.path("role").asText())) complete = false;
            for (JsonNode part : item.path("content")) {
                if ("refusal".equals(part.path("type").asText())) complete = false;
                if (!"output_text".equals(part.path("type").asText()) || !part.path("text").isTextual()) continue;
                String text = part.path("text").asText();
                if (!text.isBlank()) {
                    if (!content.isEmpty()) content.append("\n");
                    content.append(text);
                }
                for (JsonNode annotation : part.path("annotations")) addCitation(citations, annotation);
            }
        }
        if (!responsesFormat) {
            JsonNode message = root.path("choices").path(0).path("message");
            if (message.hasNonNull("refusal")) complete = false;
            if (message.path("content").isTextual()) content.append(message.path("content").asText());
        }
        if (!complete || !ProviderEndpointPolicy.hasMeaningfulContent(content.toString())) {
            String reason = root.hasNonNull("error") ? "Grok returned an error"
                : "max_output_tokens".equals(root.path("incomplete_details").path("reason").asText())
                    ? "Incomplete Grok analysis (max_output_tokens)" : "Incomplete Grok analysis";
            return AgentResult.error(name(), actualModel, reason,
                System.currentTimeMillis() - start, inputTokens, outputTokens);
        }
        for (JsonNode citation : root.path("citations")) addCitation(citations, citation);
        if (!citations.isEmpty()) {
            content.append("\n\n**📎 검색 출처 (" + citations.size() + "건)**\n");
            citations.stream().limit(10).forEach(url -> content.append("- ").append(url).append("\n"));
        }
        return new AgentResult(name(), content.toString(), actualModel, inputTokens, outputTokens,
            "success", null, System.currentTimeMillis() - start);
    }

    private static void addCitation(java.util.Set<String> citations, JsonNode node) {
        String url = node.isTextual() ? node.asText() : node.path("url").asText("");
        if (url.startsWith("https://") || url.startsWith("http://")) citations.add(url);
    }
}
