package com.bitman.justbuy.service;

import com.bitman.justbuy.ai.MultiAgentOrchestrator;
import com.bitman.justbuy.condition.run.ConditionRunService;
import com.bitman.justbuy.controller.AnalysisController;
import com.bitman.justbuy.controller.ApiException;
import com.bitman.justbuy.controller.SubscriptionAccessGuard;
import com.bitman.justbuy.dto.AnalysisRequest;
import com.bitman.justbuy.dto.AnalysisResponse;
import com.bitman.justbuy.dto.StockPick;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.HttpStatus;

import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.*;

class PersonalAnalysisIsolationTest {
    private static final String QUERY = "Fixture (000001) 상세 분석";
    private static final String AT = "2026-10-12T01:00:00Z";
    @TempDir Path dir;
    private final ObjectMapper mapper = new ObjectMapper();
    private final MultiAgentOrchestrator orchestrator = mock(MultiAgentOrchestrator.class);

    private AnalysisService service() {
        return new AnalysisService(orchestrator, new ConditionSearchFormulaCatalog(), null,
            mapper, dir.toString(), Clock.fixed(Instant.parse(AT), ZoneOffset.UTC));
    }

    private AnalysisResponse result(String mode, String query) {
        var pick = new StockPick("Fixture", "000001", "1,000", null, null, "watch", "fixture",
            0, "", "fixture", "fixture", AT);
        return new AnalysisResponse(mode, query, List.of(), null, "report", List.of(pick), null, AT,
            true, new AnalysisResponse.Metadata(1, 1, 1, "COMPLETE"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"분석해줘", "종목분석"})
    void scopedInvestorQuestionCannotTurnIntoAnUnrelatedMarketScreen(String mode) {
        var broadSearch = mock(KeywordConditionAnalysisService.class);
        var service = new AnalysisService(orchestrator, new ConditionSearchFormulaCatalog(), broadSearch,
            mapper, dir.toString(), Clock.fixed(Instant.parse(AT), ZoneOffset.UTC));
        String query = "가상종목 (123451) 외국인 기관 쌍끌이 매수 수급 분석";
        when(orchestrator.runAnalysis(query, mode)).thenReturn(result(mode, query));
        var report = service.runLiveAnalysis(query, mode);
        assertThat(report.query()).isEqualTo(query);
        verifyNoInteractions(broadSearch);
        verify(orchestrator).runAnalysis(query, mode);
    }

    @ParameterizedTest
    @ValueSource(strings = {"분석해줘", "종목분석"})
    void personalResultNeverEntersSharedFilesLiveCacheOrTracking(String mode) throws Exception {
        var service = service();
        var tracking = mock(TrackRecordService.class);
        service.configureTracking(tracking);
        var report = result(mode, QUERY);
        when(orchestrator.runAnalysis(QUERY, mode)).thenReturn(report);

        assertThat(service.runLiveAnalysis(QUERY, mode)).isEqualTo(report);
        assertThat(service.getCachedLive(QUERY, mode)).isNull();
        assertThat(dir.resolve(mode + ".json")).doesNotExist();
        verifyNoInteractions(tracking);

        // Old files may exist on disk. Neither fresh nor history readers may expose them.
        var legacy = result(mode, "earlier request");
        var file = dir.resolve(mode + ".json");
        mapper.writeValue(file.toFile(), legacy);
        service.saveAnalysis(mode, report);
        assertThat(mapper.readValue(file.toFile(), AnalysisResponse.class)).isEqualTo(legacy);
        assertThat(service.getPrecomputed(mode)).isNull();
        assertThat(service.getStoredPrecomputed(mode)).isNull();
        service.saveAnalysis("BREAKOUT", report);
        assertThat(dir.resolve("BREAKOUT.json")).doesNotExist();
    }

    @ParameterizedTest
    @ValueSource(strings = {"분석해줘", "종목분석"})
    void apiOnlyRoutesPersonalResultToTheRequestingJob(String mode) {
        var pipeline = mock(ConditionSearchPipeline.class);
        var jobs = mock(AsyncJobManager.class);
        var runs = new ConditionRunService();
        var controller = new AnalysisController(pipeline, jobs, mock(SubscriptionAccessGuard.class),
            runs, new TradingResearchViewService(), new LiveAnalysisQuotaService());
        var owner = UUID.randomUUID();
        var report = result(mode, QUERY);
        when(pipeline.isValidMode(mode)).thenReturn(true);
        when(jobs.createJob(owner)).thenReturn("private-job");
        when(pipeline.runLiveAnalysis(QUERY, mode)).thenReturn(report);

        assertThat(controller.liveAnalysis(owner, new AnalysisRequest(QUERY, mode)).getStatusCode())
            .isEqualTo(HttpStatus.ACCEPTED);
        verify(jobs, timeout(2000)).markComplete("private-job", report);
        verify(pipeline, never()).getCachedLive(anyString(), anyString());
        assertThat(runs.recent(1).getFirst().query()).isNull();
        var error = assertThrows(ApiException.class, () -> controller.getPrecomputed(UUID.randomUUID(), mode));
        assertThat(error.getStatus()).isEqualTo(HttpStatus.NOT_FOUND);
        verify(pipeline, never()).getPrecomputed(anyString());
    }

    @ParameterizedTest
    @ValueSource(strings = {"BREAKOUT", "REVERSAL_EDGE", "FLOW_LEADER", "CATALYST_BURST"})
    void publicModesKeepTheirVerifiedCacheAndPublishedSnapshots(String mode) {
        var service = service();
        var report = result(mode, "public");
        when(orchestrator.runAnalysis("public", mode)).thenReturn(report);

        assertThat(service.runLiveAnalysis("public", mode)).isEqualTo(report);
        assertThat(service.getCachedLive("public", mode)).isEqualTo(report);
        assertThat(service.getPrecomputed(mode)).isEqualTo(report);
        assertThat(service.getStoredPrecomputed(mode)).isEqualTo(report);
    }
}
