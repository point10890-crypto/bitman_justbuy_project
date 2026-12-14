package com.bitman.justbuy.ai;

import com.bitman.justbuy.ai.agent.AiAgent;
import com.bitman.justbuy.dto.AgentResult;
import com.bitman.justbuy.dto.ConsensusResult;
import com.bitman.justbuy.dto.StockPick;
import com.bitman.justbuy.service.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

class ExplicitStockAnalysisTest {
    private static final String QUERY = "테스트전자 (123456) 단타 상세 분석";
    private static final String SOURCE = "KIS_INTSTOCK_MULTPRICE_KRX";
    private static final String OTHER = """
        {"name":"다른종목","code":"005930","action":"매수","confidence":0.8,"reasons":["관계없는 근거"]}
        """;
    private static final String TARGET = """
        {"name":"모델이 붙인 이름","code":"123456","action":"관망","confidence":0.7,"reasons":["확인된 근거"]}
        """;

    private final AiAgent agent = mock(AiAgent.class);
    private final MarketDataService market = mock(MarketDataService.class);
    private final KeywordSearchDataService lookup = mock(KeywordSearchDataService.class);
    private final KisApiService kis = mock(KisApiService.class);
    private final DartApiService dart = mock(DartApiService.class);
    private final Instant checked = Instant.now().minusSeconds(2);

    private MultiAgentOrchestrator orchestrator(String picks) {
        when(agent.name()).thenReturn("chatgpt");
        when(agent.isAvailable()).thenReturn(true);
        String message = "```json:analysis\n{\"stocks\":[" + picks + "]}\n```";
        when(agent.analyze(anyString(), anyString())).thenReturn(
            new AgentResult("chatgpt", message, "fixture", 1, 2, "success", null, 1));
        var service = new MultiAgentOrchestrator(List.of(agent), market, new ConsensusEngine(), dart,
            mock(FinancialScorer.class), kis, mock(TrackRecordService.class), mock(RestTemplate.class), new ObjectMapper());
        service.configureStockLookup(lookup);
        return service;
    }

    private KeywordSearchDataService.Quote quote(String code, String name, String price, Instant fetchedAt) {
        return new KeywordSearchDataService.Quote(code, name, "KOSPI", new BigDecimal(price), null, null, null,
            SOURCE, fetchedAt, null);
    }

    @Test void onlyTheVerifiedRequestedCodeIsPublishedAcrossAllRepresentations() {
        when(lookup.lookup("123456")).thenReturn(quote("123456", "테스트전자", "42000", checked));
        when(kis.isAvailable()).thenReturn(true);
        when(kis.fetchFormattedKisData("123456")).thenReturn("외부 순위 언급\n다른종목(005930)");
        var response = orchestrator(OTHER + "," + TARGET).runAnalysis(QUERY, "분석해줘");

        verify(lookup).lookup("123456");
        verifyNoInteractions(market);
        verify(kis, never()).fetchAllRankings();
        verify(kis).fetchFormattedKisData("123456");
        verify(dart).fetchFinancialEvidence(List.of("123456"));
        verify(agent).analyze(anyString(), contains("테스트전자 (123456) 현재가 42,000원"));
        assertThat(response.stockPicks()).extracting(StockPick::code).containsExactly("123456");
        StockPick pick = response.stockPicks().getFirst();
        assertThat(pick.name()).isEqualTo("테스트전자");
        assertThat(pick.currentPrice()).isEqualTo("42,000");
        assertThat(pick.quoteSource()).isEqualTo(SOURCE);
        assertThat(pick.quoteCheckedAt()).isEqualTo(checked.toString());
        assertThat(response.finalContent()).contains("테스트전자 (123456)").doesNotContain("005930", "다른종목", "모델이 붙인 이름");
        assertThat(response.round1()).singleElement().satisfies(result ->
            assertThat(result.content()).contains("테스트전자 (123456)").doesNotContain("005930", "다른종목"));
        assertThat(response.consensus().stocks()).extracting(ConsensusResult.ConsensusStock::code).containsExactly("123456");
    }

    @Test void aDifferentStockCannotReplaceARequestedStockMissingFromTheModelResponse() {
        when(lookup.lookup("123456")).thenReturn(quote("123456", "테스트전자", "42000", checked));
        var response = orchestrator(OTHER).runAnalysis("123456 종목 분석", "종목분석");
        assertThat(response.stockPicks()).isEmpty();
        assertThat(response.finalContent()).doesNotContain("005930", "다른종목");
        assertThat(response.round1()).allSatisfy(result -> assertThat(result.content()).doesNotContain("005930"));
        assertThat(response.consensus()).isNull();
    }

    @Test void invalidQuotesNeverReachTheModelOrFallBackToTheMarket() {
        var service = orchestrator(TARGET);
        when(lookup.lookup("123456"))
            .thenReturn(null)
            .thenReturn(quote("000660", "다른종목", "500", checked))
            .thenReturn(quote("123456", " ", "500", checked))
            .thenReturn(quote("123456", "테스트전자", "0", checked))
            .thenReturn(quote("123456", "테스트전자", "1.1", checked))
            .thenReturn(quote("123456", "테스트전자", "500", checked.minusSeconds(3600)))
            .thenThrow(new IllegalStateException("provider unavailable"));
        for (int i = 0; i < 7; i++) {
            assertThatThrownBy(() -> service.runAnalysis(QUERY, "분석해줘"))
                .isInstanceOf(StockQuoteUnavailableException.class);
        }
        verify(agent, never()).analyze(anyString(), anyString());
        verifyNoInteractions(market, kis, dart);
    }

    @Test void preserveGeneralAndScheduledQueries() {
        assertThat(MultiAgentOrchestrator.explicitStockCode("005930 주가", "분석해줘")).isEqualTo("005930");
        for (String query : List.of("삼성전자", "005930,000660 비교", "두 종목 (123456) (005930)",
                "주가 123456원", "거래량 123456주", "20261214")) {
            assertThat(MultiAgentOrchestrator.explicitStockCode(query, "분석해줘")).isNull();
        }
        assertThat(MultiAgentOrchestrator.explicitStockCode(QUERY, "BREAKOUT")).isNull();
    }
}
