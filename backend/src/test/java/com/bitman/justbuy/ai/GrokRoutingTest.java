package com.bitman.justbuy.ai;

import com.bitman.justbuy.ai.agent.GeminiAgent;
import com.bitman.justbuy.ai.agent.GrokAgent;
import com.bitman.justbuy.dto.AgentResult;
import com.bitman.justbuy.service.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.RestTemplate;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class GrokRoutingTest {
    private final GrokAgent grok = mock(GrokAgent.class);
    private final GeminiAgent gemini = mock(GeminiAgent.class);

    private MultiAgentOrchestrator orchestrator(boolean hasXai, boolean hasGemini) {
        when(grok.name()).thenReturn("grok");
        when(gemini.name()).thenReturn("gemini");
        when(grok.isAvailable()).thenReturn(hasXai);
        when(gemini.isAvailable()).thenReturn(hasGemini);
        var market = mock(MarketDataService.class);
        when(market.fetchFormattedMarketData()).thenReturn("");
        return new MultiAgentOrchestrator(List.of(grok,gemini), market, new ConsensusEngine(),
            mock(DartApiService.class), mock(FinancialScorer.class), mock(KisApiService.class),
            mock(TrackRecordService.class), mock(RestTemplate.class), new ObjectMapper());
    }

    private AgentResult ok(String name) {
        return new AgentResult(name, "확인된 종목 없음", "fixture", 1, 2, "success", null, 1);
    }

    @Test void missingXaiUsesGeminiOnceAndDoesNotReportGrokSuccess() {
        var service = orchestrator(false, true);
        when(gemini.analyze(anyString(), anyString())).thenReturn(ok("gemini"));
        var response = service.runAnalysis("시장 요약", "BREAKOUT");
        verify(gemini).analyze(anyString(), anyString());
        verify(grok, never()).analyzeForMode(anyString(), anyString(), anyString());
        assertThat(response.metadata().agentsUsed()).isEqualTo(1);
        assertThat(response.metadata().agentsSucceeded()).isEqualTo(1);
        assertThat(response.round1().stream().filter(r -> "success".equals(r.status())))
            .extracting(AgentResult::agent).containsExactly("gemini");
    }

    @Test void successfulXaiDoesNotDuplicateTheProviderCall() {
        var service = orchestrator(true, true);
        when(grok.analyzeForMode(anyString(), anyString(), anyString())).thenReturn(ok("grok"));
        var response = service.runAnalysis("시장 요약", "BREAKOUT");
        verify(grok).analyzeForMode(anyString(), anyString(), eq("BREAKOUT"));
        verify(gemini, never()).analyze(anyString(), anyString());
        assertThat(response.metadata().agentsSucceeded()).isEqualTo(1);
    }

    @Test void failureUsesGeminiWithoutAttributingItsWorkToXai() {
        var service = orchestrator(true, true);
        when(grok.analyzeForMode(anyString(), anyString(), anyString())).thenReturn(
            AgentResult.error("grok", "fixture", "HTTP 401 invalid_api_key", 1));
        when(gemini.analyze(anyString(), anyString())).thenReturn(ok("gemini"));
        var result = service.runAnalysis("시장 요약", "BREAKOUT");
        verify(gemini).analyze(anyString(), anyString());
        assertThat(result.round1()).extracting(AgentResult::agent).containsExactly("gemini");
        assertThat(result.metadata().agentsUsed()).isEqualTo(1);
    }

    @Test void neitherConfiguredDoesNotManufactureASuccess() {
        var service = orchestrator(false, false);
        var response = service.runAnalysis("시장 요약", "BREAKOUT");
        assertThat(response.metadata().agentsSucceeded()).isZero();
        verify(gemini, never()).analyze(anyString(), anyString());
        verify(grok, never()).analyzeForMode(anyString(), anyString(), anyString());
    }
}
