package com.bitman.justbuy.controller;

import com.bitman.justbuy.dto.AnalysisRequest;
import com.bitman.justbuy.dto.AnalysisResponse;
import com.bitman.justbuy.entity.SubscriptionStatus;
import com.bitman.justbuy.condition.run.ConditionRunEventType;
import com.bitman.justbuy.condition.run.ConditionRunService;
import com.bitman.justbuy.condition.run.ConditionRunTrigger;
import com.bitman.justbuy.repository.UserRepository;
import com.bitman.justbuy.service.AsyncJobManager;
import com.bitman.justbuy.service.AnalysisOutcome;
import com.bitman.justbuy.service.AnalysisService;
import com.bitman.justbuy.service.ConditionSearchPipeline;
import com.bitman.justbuy.service.LiveAnalysisQuotaService;
import com.bitman.justbuy.service.SubscriptionService;
import com.bitman.justbuy.service.StockQuoteUnavailableException;
import com.bitman.justbuy.service.TradingResearchViewService;
import com.bitman.justbuy.service.AsyncJobManager.JobEntry;
import com.bitman.justbuy.service.AsyncJobManager.JobStatus;
import jakarta.validation.Valid;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/analysis")
public class AnalysisController {

    private static final Logger log = LoggerFactory.getLogger(AnalysisController.class);
    private final ConditionSearchPipeline conditionSearchPipeline;
    private final AsyncJobManager jobManager;
    private final SubscriptionAccessGuard subscriptionAccessGuard;
    private final ConditionRunService conditionRunService;
    private final TradingResearchViewService tradingResearchViewService;
    private final LiveAnalysisQuotaService liveAnalysisQuotaService;

    public AnalysisController(ConditionSearchPipeline conditionSearchPipeline,
                               AsyncJobManager jobManager, SubscriptionAccessGuard subscriptionAccessGuard,
                               ConditionRunService conditionRunService,
                               TradingResearchViewService tradingResearchViewService,
                               LiveAnalysisQuotaService liveAnalysisQuotaService) {
        this.conditionSearchPipeline = conditionSearchPipeline;
        this.jobManager = jobManager;
        this.subscriptionAccessGuard = subscriptionAccessGuard;
        this.conditionRunService = conditionRunService;
        this.tradingResearchViewService = tradingResearchViewService;
        this.liveAnalysisQuotaService = liveAnalysisQuotaService;
    }

    private void requireProSubscription(UUID userId) {
        subscriptionAccessGuard.requirePro(userId);
    }

    @GetMapping("/pipeline")
    public ResponseEntity<Map<String, Object>> pipeline(@AuthenticationPrincipal UUID userId) {
        requireProSubscription(userId);
        return ResponseEntity.ok(conditionSearchPipeline.describe());
    }

    @GetMapping("/{mode}")
    public ResponseEntity<AnalysisResponse> getPrecomputed(@AuthenticationPrincipal UUID userId,
                                                            @PathVariable String mode) {
        requireProSubscription(userId);
        String decodedMode = java.net.URLDecoder.decode(mode, java.nio.charset.StandardCharsets.UTF_8);

        if (!conditionSearchPipeline.isValidMode(decodedMode)) {
            throw new IllegalArgumentException("Invalid mode: " + decodedMode);
        }

        AnalysisResponse data = AnalysisService.isPersonalMode(decodedMode) ? null
            : conditionSearchPipeline.getPrecomputed(decodedMode);
        if (data == null) {
            throw new ApiException(HttpStatus.NOT_FOUND, "No pre-computed result available for mode: " + decodedMode);
        }

        return ResponseEntity.ok(data);
    }

    /**
     * 비동기 라이브 분석 시작 — 즉시 jobId 반환.
     * Render 30초 HTTP 타임아웃 회피.
     */
    @PostMapping("/live")
    public ResponseEntity<?> liveAnalysis(@AuthenticationPrincipal UUID userId,
                                                              @Valid @RequestBody AnalysisRequest request) {
        requireProSubscription(userId);

        if (!conditionSearchPipeline.isValidMode(request.mode())) {
            throw new IllegalArgumentException("Invalid mode: " + request.mode());
        }

        boolean personal = AnalysisService.isPersonalMode(request.mode());
        var run = conditionRunService.create(ConditionRunTrigger.LIVE_ANALYSIS, request.mode(),
            personal ? null : request.query());

        AnalysisResponse cached = personal ? null
            : conditionSearchPipeline.getCachedLive(request.query(), request.mode());
        if (cached != null) {
            log.info("[API] Cache hit: mode={}, query={}", request.mode(), request.query());
            conditionRunService.recordEvent(run.runId(), ConditionRunEventType.CACHE_HIT,
                "live analysis cache hit", Map.of("mode", request.mode()));
            conditionRunService.markComplete(run.runId(), cached);
            return ResponseEntity.ok(cached);
        }

        // 캐시 미스 = 실제 LLM 에이전트 호출. 이 지점에서만 쿼터를 소비한다.
        // 캐시 적중은 비용이 없으므로 차감하지 않는다.
        var reservation = liveAnalysisQuotaService.reserve(userId);
        if (reservation.isEmpty()) {
            int quota = liveAnalysisQuotaService.quota();
            conditionRunService.recordEvent(run.runId(), ConditionRunEventType.NOTIFICATION_SKIPPED,
                "live analysis quota exceeded", Map.of("dailyQuota", quota));
            conditionRunService.markFailed(run.runId(), "live analysis quota exceeded");
            throw new ApiException(HttpStatus.TOO_MANY_REQUESTS,
                "오늘 라이브 분석 " + quota + "회를 모두 사용했습니다. 예약 분석 결과는 계속 이용할 수 있습니다.",
                "LIVE_ANALYSIS_QUOTA_EXCEEDED");
        }

        log.info("[API] Live analysis started: mode={}, quotaLeft={}",
            request.mode(), liveAnalysisQuotaService.remaining(userId));
        String jobId = jobManager.createJob(userId);
        conditionRunService.recordEvent(run.runId(), ConditionRunEventType.JOB_CREATED,
            "async analysis job created", Map.of("jobId", jobId));

        // 백그라운드 스레드에서 분석 실행
        Thread.startVirtualThread(() -> {
            try {
                conditionRunService.markStarted(run.runId(), "live analysis started");
                conditionRunService.recordEvent(run.runId(), ConditionRunEventType.AI_STARTED,
                    "condition-search pipeline run started", Map.of("jobId", jobId));
                jobManager.markRunning(jobId);
                AnalysisResponse result = conditionSearchPipeline.runLiveAnalysis(request.query(), request.mode());
                AnalysisOutcome.requireSuccessfulAgents(result);
                conditionRunService.recordEvent(run.runId(), ConditionRunEventType.PICKS_PARSED,
                    "live analysis result parsed",
                    Map.of("pickCount", result.stockPicks() != null ? result.stockPicks().size() : 0));
                conditionRunService.markComplete(run.runId(), result);
                jobManager.markComplete(jobId, result);
            } catch (Exception e) {
                if (e instanceof StockQuoteUnavailableException || e instanceof AnalysisService.DuplicateAnalysisException
                        || e instanceof AnalysisService.AnalysisBusyException) {
                    reservation.orElseThrow().releaseBeforeAi();
                }
                String errMsg = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                if (personal) {
                    log.error("[API] Personal analysis job {} failed ({})", jobId, e.getClass().getSimpleName());
                } else {
                    log.error("[API] Live analysis failed for job {}: {}", jobId, errMsg, e);
                }
                jobManager.markError(jobId, errMsg);
                conditionRunService.markFailed(run.runId(), personal ? "Personal analysis failed" : errMsg);
            }
        });

        return ResponseEntity.accepted().body(Map.of(
            "jobId", jobId,
            "runId", run.runId().toString(),
            "status", "pending"
        ));
    }

    /**
     * 비동기 작업 상태 폴링.
     */
    @GetMapping("/job/{jobId}")
    public ResponseEntity<?> getJobStatus(@AuthenticationPrincipal UUID userId,
                                           @PathVariable String jobId) {
        requireProSubscription(userId);

        JobEntry job = jobManager.getJob(jobId, userId);
        if (job == null) {
            throw new ApiException(HttpStatus.NOT_FOUND, "Job not found: " + jobId);
        }

        return switch (job.status()) {
            case COMPLETE, PARTIAL -> {
                // AnalysisResponse를 직접 반환 — finalContent 필드로 프론트엔드가 완료 감지
                var result = job.result();
                if (result != null) {
                    yield ResponseEntity.ok(result);
                } else {
                    yield ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                        .body(Map.of("status", "error", "error", "분석 결과가 비어 있습니다."));
                }
            }
            case ERROR -> ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(Map.of("status", "error", "error", job.error() != null ? job.error() : "Unknown error"));
            default -> ResponseEntity.ok(Map.of("status", job.status().name().toLowerCase()));
        };
    }

    @GetMapping("/job/{jobId}/research")
    public ResponseEntity<?> getTradingResearch(@AuthenticationPrincipal UUID userId,
                                                 @PathVariable String jobId) {
        requireProSubscription(userId);
        JobEntry job = jobManager.getJob(jobId, userId);
        if (job == null) {
            throw new ApiException(HttpStatus.NOT_FOUND, "Job not found: " + jobId);
        }
        if (job.status() == JobStatus.ERROR) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(Map.of("status", "error", "errorCode", "ANALYSIS_FAILED"));
        }
        if ((job.status() != JobStatus.COMPLETE && job.status() != JobStatus.PARTIAL) || job.result() == null) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(Map.of("status", job.status().name().toLowerCase(), "message", "Research result is not ready"));
        }
        return ResponseEntity.ok(tradingResearchViewService.build(jobId, job.result()));
    }
}
