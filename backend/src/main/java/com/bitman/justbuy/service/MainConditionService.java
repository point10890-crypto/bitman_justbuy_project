package com.bitman.justbuy.service;

import com.bitman.justbuy.condition.run.ConditionRunService;
import com.bitman.justbuy.dto.AnalysisResponse;
import com.bitman.justbuy.dto.StockPick;
import com.bitman.justbuy.dto.condition.ConditionCaptureTimeDto;
import com.bitman.justbuy.dto.condition.ConditionCaptureTimesResponse;
import com.bitman.justbuy.dto.condition.ConditionCheck;
import com.bitman.justbuy.dto.condition.ConditionSection;
import com.bitman.justbuy.dto.condition.ConditionSectionResponse;
import com.bitman.justbuy.dto.condition.ConditionSignalDto;
import com.bitman.justbuy.dto.condition.MainConditionResponse;
import com.bitman.justbuy.dto.condition.TrackRecordSummary;
import com.bitman.justbuy.util.StockUniverseFilters;
import com.fasterxml.jackson.databind.JsonNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@Service
public class MainConditionService {

    private static final Logger log = LoggerFactory.getLogger(MainConditionService.class);
    private static final DateTimeFormatter KST_FORMATTER = DateTimeFormatter.ISO_OFFSET_DATE_TIME
        .withZone(ZoneId.of("Asia/Seoul"));
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final DateTimeFormatter CAPTURE_TIME_FORMATTER =
        DateTimeFormatter.ofPattern("a hh:mm", Locale.KOREA);

    private static final String NOTICE =
        "조건검색 결과는 투자 참고용 정보이며, 특정 종목의 매수/매도 추천이나 수익 보장을 의미하지 않습니다.";

    private final Clock clock;
    private final ConditionSearchPipeline conditionSearchPipeline;
    private final ShortTermRealtimeScanner shortTermRealtimeScanner;
    private final JonggaV2SearchService jonggaV2SearchService;
    private final LeaderConditionEngine leaderConditionEngine;
    private final TrackRecordService trackRecordService;
    private ConditionRunService conditionRunService;
    private ConditionEngineSectionService engineSections;
    private JonggaPrecloseScanner jonggaPreclose;
    private PullbackReboundScanner pullbackScanner;

    @Autowired(required = false)
    void configurePullbackScanner(PullbackReboundScanner scanner) {
        this.pullbackScanner = scanner;
    }

    @Autowired(required = false)
    void configureConditionRuns(ConditionRunService conditionRunService) {
        this.conditionRunService = conditionRunService;
    }

    /** 정석 검출기(조건검색 엔진). 응답이 없으면 아래 기존 원천을 그대로 쓴다. */
    @Autowired(required = false)
    void configureEngineSections(ConditionEngineSectionService engineSections) {
        this.engineSections = engineSections;
    }

    @Autowired(required = false)
    void configureJonggaPreclose(JonggaPrecloseScanner jonggaPreclose) {
        this.jonggaPreclose = jonggaPreclose;
    }

    public MainConditionService(ConditionSearchPipeline conditionSearchPipeline) {
        this(conditionSearchPipeline, (ShortTermRealtimeScanner) null, null, null);
    }

    @Autowired
    public MainConditionService(ConditionSearchPipeline conditionSearchPipeline,
                                ObjectProvider<ShortTermRealtimeScanner> shortTermRealtimeScannerProvider,
                                ObjectProvider<JonggaV2SearchService> jonggaV2SearchServiceProvider,
                                ObjectProvider<LeaderConditionEngine> leaderConditionEngineProvider,
                                ObjectProvider<TrackRecordService> trackRecordServiceProvider) {
        this(conditionSearchPipeline,
            shortTermRealtimeScannerProvider.getIfAvailable(),
            jonggaV2SearchServiceProvider.getIfAvailable(),
            leaderConditionEngineProvider.getIfAvailable(), trackRecordServiceProvider.getIfAvailable());
    }

    MainConditionService(ConditionSearchPipeline conditionSearchPipeline,
                         ShortTermRealtimeScanner shortTermRealtimeScanner) {
        this(conditionSearchPipeline, shortTermRealtimeScanner, null, null);
    }

    MainConditionService(ConditionSearchPipeline conditionSearchPipeline,
                         ShortTermRealtimeScanner shortTermRealtimeScanner,
                         JonggaV2SearchService jonggaV2SearchService) {
        this(conditionSearchPipeline, shortTermRealtimeScanner, jonggaV2SearchService, null);
    }

    MainConditionService(ConditionSearchPipeline conditionSearchPipeline,
                         ShortTermRealtimeScanner shortTermRealtimeScanner,
                         JonggaV2SearchService jonggaV2SearchService,
                         LeaderConditionEngine leaderConditionEngine) {
        this(conditionSearchPipeline, shortTermRealtimeScanner, jonggaV2SearchService, leaderConditionEngine, null);
    }

    MainConditionService(ConditionSearchPipeline conditionSearchPipeline,
                         ShortTermRealtimeScanner shortTermRealtimeScanner,
                         JonggaV2SearchService jonggaV2SearchService,
                         LeaderConditionEngine leaderConditionEngine,
                         TrackRecordService trackRecordService) {
        this(conditionSearchPipeline, shortTermRealtimeScanner, jonggaV2SearchService, leaderConditionEngine,
            trackRecordService, Clock.systemUTC());
    }

    MainConditionService(ConditionSearchPipeline conditionSearchPipeline,
                         ShortTermRealtimeScanner shortTermRealtimeScanner,
                         JonggaV2SearchService jonggaV2SearchService,
                         LeaderConditionEngine leaderConditionEngine,
                         TrackRecordService trackRecordService, Clock clock) {
        this.clock = clock;
        this.conditionSearchPipeline = conditionSearchPipeline;
        this.shortTermRealtimeScanner = shortTermRealtimeScanner;
        this.jonggaV2SearchService = jonggaV2SearchService;
        this.leaderConditionEngine = leaderConditionEngine;
        this.trackRecordService = trackRecordService;
    }

    public MainConditionResponse getMain() {
        String asOf = nowKst();
        ConditionSectionResponse shortTerm = getSection(ConditionSection.SHORT_TERM);
        ConditionSectionResponse swing = getSection(ConditionSection.SWING);
        ConditionSectionResponse pullback = getSection(ConditionSection.PULLBACK);
        ConditionSectionResponse leaders = getSection(ConditionSection.LEADERS);
        ConditionSectionResponse themes = getSection(ConditionSection.THEMES);
        ConditionSectionResponse closingBet = getSection(ConditionSection.CLOSING_BET);

        // Completed daily bars have a session date, not an intraday alert timestamp.
        ConditionSectionResponse alerts = alertsSection(shortTerm, swing, leaders, themes, closingBet);

        return MainConditionResponse.full(
            asOf,
            new MainConditionResponse.Sections(shortTerm, swing, pullback, leaders, themes, closingBet, alerts),
            trackRecordService != null ? trackRecordService.getMeasuredSummary() : new TrackRecordSummary(0, "-", "-"),
            NOTICE
        );
    }

    /**
     * 미구독자용 미리보기 — 종목을 특정할 수 있는 값은 <b>서버에서</b> 가린다.
     *
     * <p>가치를 보여줘야 구독으로 이어지므로 섹션 구성·포착 시각·건수·성과 요약은 그대로 두고,
     * 종목명/종목코드/가격만 가린다. 클라이언트에서만 가리면 응답 본문에 원본이 남아
     * 개발자도구로 그대로 읽히므로 여기서 처리해야 한다.
     *
     * @param tier 회원 티어 문자열 (구독 유도 문구 분기에 사용)
     */
    public MainConditionResponse getMainPreview(String tier) {
        MainConditionResponse full = getMain();
        MainConditionResponse.Sections s = full.sections();

        MainConditionResponse.Sections masked = new MainConditionResponse.Sections(
            maskSection(s.shortTerm()),
            maskSection(s.swing()),
            maskSection(s.pullback()),
            maskSection(s.leaders()),
            maskSection(s.themes()),
            maskSection(s.closingBet()),
            maskSection(s.alerts())
        );

        return new MainConditionResponse(
            full.asOf(),
            masked,
            full.trackRecord(),
            NOTICE,
            true,
            tier
        );
    }

    private static ConditionSectionResponse maskSection(ConditionSectionResponse section) {
        if (section == null) return null;
        List<ConditionSignalDto> masked = section.signals() == null
            ? List.of()
            : section.signals().stream().map(MainConditionService::maskSignal).toList();
        return new ConditionSectionResponse(
            section.key(),
            section.slug(),
            section.title(),
            section.mode(),
            section.endpoint(),
            section.asOf(),
            section.sourceStatus(),
            masked,
            section.latestAnalysis()
        );
    }

    private static ConditionSignalDto maskSignal(ConditionSignalDto signal) {
        if (ConditionSection.PULLBACK.legacyMode().equals(signal.mode())) {
            // The daily explanation and risk text can contain identifiable prices and stock names.
            return new ConditionSignalDto(signal.section(), signal.mode(), signal.rank(), maskName(signal.stockName()),
                "", "-", "-", "-", "-", "-", signal.status(), signal.ruleScore(), 0, signal.finalScore(),
                "구독 후 상세 분석을 확인할 수 있습니다.", List.of("구독 후 공개"), List.of("구독 후 공개"),
                "구독 후 공개", signal.capturedAt(), List.of());
        }
        return new ConditionSignalDto(
            signal.section(),
            signal.mode(),
            signal.rank(),
            maskName(signal.stockName()),
            "",
            maskNumber(signal.capturePrice()),
            maskNumber(signal.currentPrice()),
            maskNumber(signal.highPrice()),
            maskNumber(signal.stopLoss()),
            signal.maxReturnPct(),
            signal.status(),
            signal.ruleScore(),
            signal.aiScore(),
            signal.finalScore(),
            "구독 후 상세 분석을 확인할 수 있습니다.",
            List.of("구독 후 공개"),
            signal.riskFlags(),
            signal.invalidation(),
            signal.capturedAt()
        );
    }

    /** 첫 글자만 남기고 가린다. 몇 글자짜리 종목인지까지만 보인다. */
    private static String maskName(String name) {
        if (name == null || name.isBlank()) return "○○";
        String trimmed = name.trim();
        if (trimmed.length() <= 1) return "○";
        return trimmed.charAt(0) + "○".repeat(trimmed.length() - 1);
    }

    /** 자릿수만 남기고 숫자를 가린다. 가격대는 짐작되되 정확한 값은 감춘다. */
    private static String maskNumber(String value) {
        if (value == null || value.isBlank() || "-".equals(value)) return "-";
        if (value.startsWith("+") || value.startsWith("-")) return value;
        return value.replaceAll("[0-9]", "X");
    }

    public ConditionSectionResponse getSection(String slug) {
        return getSection(ConditionSection.fromSlug(slug));
    }

    public ConditionCaptureTimesResponse getCaptureTimes() {
        ConditionSectionResponse shortTerm = getSection(ConditionSection.SHORT_TERM);
        ConditionSectionResponse swing = getSection(ConditionSection.SWING);
        ConditionSectionResponse pullback = getSection(ConditionSection.PULLBACK);
        ConditionSectionResponse leaders = getSection(ConditionSection.LEADERS);
        ConditionSectionResponse themes = getSection(ConditionSection.THEMES);
        ConditionSectionResponse closingBet = getSection(ConditionSection.CLOSING_BET);
        return captureTimesResponse(
            "/api/conditions/capture-times",
            nowKst(),
            alertSourceStatus(shortTerm, swing, leaders, themes, closingBet),
            List.of(shortTerm, swing, pullback, leaders, themes, closingBet)
        );
    }

    public ConditionCaptureTimesResponse getCaptureTimes(String slug) {
        ConditionSection section = ConditionSection.fromSlug(slug);
        ConditionSectionResponse response = getSection(section);
        return captureTimesResponse(
            "/api/conditions/" + section.slug() + "/capture-times",
            section == ConditionSection.PULLBACK ? response.asOf() : nowKst(),
            response.sourceStatus(),
            List.of(response)
        );
    }

    private ConditionLiquidityService liquidity;

    @Autowired
    public void configureLiquidity(ConditionLiquidityService liquidity) { this.liquidity = liquidity; }

    private ConditionCaptureStore captures;
    @Autowired(required=false) public void configureCaptures(ConditionCaptureStore captures) { this.captures=captures; }

    public ConditionSectionResponse getSection(ConditionSection section) {
        // Read the already verified daily snapshot without a live liquidity lookup or intraday tracking.
        if (section == ConditionSection.PULLBACK) return pullbackSection();
        ConditionSectionResponse raw = rawSection(section);
        if (section == ConditionSection.CLOSING_BET && JonggaPrecloseScanner.isPrecloseStatus(raw.sourceStatus())) {
            return raw; // Preserve the frozen selection and observations used in the cutoff decision.
        }
        if (liquidity == null || !section.hasAnalysisMode() || raw.signals().isEmpty()) return raw;
        boolean verifiedRealtime = isVerifiedShortTermPublication(section, raw);
        var signals = verifiedRealtime ? raw.signals() : liquidity.filterSignals(section.legacyMode(), raw.signals(), 3);
        if (captures != null) {
            captures.record("publication",section.legacyMode(),"pool",clock.instant(),Map.of(
                "sourceStatus",raw.sourceStatus(),"sourceAsOf",raw.asOf(),"signals",signals));
            captures.watch(signals);
        }
        if (verifiedRealtime) return raw;
        return new ConditionSectionResponse(raw.key(), raw.slug(), raw.title(), raw.mode(), raw.endpoint(),
            raw.asOf(), signals.isEmpty() ? "LIQUIDITY_UNCONFIRMED" : raw.sourceStatus(), signals, raw.latestAnalysis());
    }

    private ConditionSectionResponse pullbackSection() {
        if (pullbackScanner != null) {
            try {
                var result = pullbackScanner.latest();
                if (result != null && result.signals() != null) return result;
            } catch (RuntimeException ex) {
                log.warn("Pullback snapshot unavailable ({})", ex.getClass().getSimpleName());
            }
        }
        return ConditionSection.PULLBACK.unavailable();
    }

    private static boolean isVerifiedShortTermPublication(ConditionSection section, ConditionSectionResponse response) {
        if (section != ConditionSection.SHORT_TERM || !"REALTIME_SCAN".equals(response.sourceStatus())
            || response.signals().size() > 3) return false;
        LocalDate session = observationSession(response.asOf());
        return session != null && response.signals().stream().allMatch(signal -> signal != null
            && section.legacyMode().equals(signal.mode())
            && hasMeasuredPass(signal, "liquidity.0", "liquidity", ConditionLiquidityService.LIQUIDITY_CHECK_SOURCE, session)
            && hasMeasuredPass(signal, ShortTermBreakoutEvidence.BREAKOUT_CHECK, "technical", ShortTermBreakoutEvidence.SOURCE, session));
    }

    private static boolean hasMeasuredPass(ConditionSignalDto signal, String id, String category, String source, LocalDate session) {
        return signal.conditionChecks().stream().anyMatch(check -> id.equals(check.id()) && category.equals(check.category())
            && "PASS".equals(check.status()) && source.equals(check.source())
            && check.observedValue() != null && !check.observedValue().isBlank()
            && session.equals(observationSession(check.observedAt())));
    }

    private static LocalDate observationSession(String value) {
        if (value == null) return null;
        try {
            return OffsetDateTime.parse(value).atZoneSameInstant(KST).toLocalDate();
        } catch (DateTimeParseException ignored) {
            return null;
        }
    }

    private ConditionSectionResponse rawSection(ConditionSection section) {
        if (!section.hasAnalysisMode()) {
            ConditionSectionResponse shortTerm = getSection(ConditionSection.SHORT_TERM);
            ConditionSectionResponse swing = getSection(ConditionSection.SWING);
            ConditionSectionResponse leaders = getSection(ConditionSection.LEADERS);
            ConditionSectionResponse themes = getSection(ConditionSection.THEMES);
            ConditionSectionResponse closingBet = getSection(ConditionSection.CLOSING_BET);
            return alertsSection(shortTerm, swing, leaders, themes, closingBet);
        }

        if (section == ConditionSection.CLOSING_BET && jonggaPreclose != null) {
            var preview = jonggaPreclose.section();
            if (preview.isPresent()) return preview.get();
        }

        if (engineSections != null) {
            Optional<ConditionSectionResponse> fromEngine = engineSections.section(section);
            if (fromEngine.isPresent()) return fromEngine.get();
        }

        if (section == ConditionSection.SHORT_TERM) {
            Optional<ShortTermRealtimeScanner.ScanSnapshot> snapshot = latestShortTermRealtime();
            if (snapshot.isPresent()) {
                return new ConditionSectionResponse(
                    section.responseKey(),
                    section.slug(),
                    section.title(),
                    section.legacyMode(),
                    "/api/conditions/" + section.slug(),
                    snapshot.get().asOf(),
                    snapshot.get().sourceStatus(),
                    snapshot.get().signals(),
                    snapshot.get().signals().isEmpty() ? null : latestAnalysis(section.legacyMode())
                );
            }
        }

        if (section == ConditionSection.LEADERS) {
            Optional<LeaderConditionEngine.LeaderSnapshot> snapshot = latestLeaderSnapshot();
            if (snapshot.isPresent()) {
                return new ConditionSectionResponse(
                    section.responseKey(),
                    section.slug(),
                    section.title(),
                    section.legacyMode(),
                    "/api/conditions/" + section.slug(),
                    snapshot.get().asOf(),
                    snapshot.get().sourceStatus(),
                    snapshot.get().signals(),
                    snapshot.get().signals().isEmpty() ? null : latestAnalysis(section.legacyMode())
                );
            }
        }

        if (section == ConditionSection.CLOSING_BET) {
            return closingBetSection();
        }

        AnalysisResponse response = null;
        boolean stale = false;
        try {
            response = conditionSearchPipeline.getPrecomputed(section.legacyMode());
        } catch (Exception ignored) {
            response = null;
        }

        if (response == null) {
            try {
                response = conditionSearchPipeline.getStoredPrecomputed(section.legacyMode());
                stale = response != null;
            } catch (Exception ignored) {
                response = null;
                stale = false;
            }
        }

        boolean hasPicks = response != null
            && response.stockPicks() != null
            && !response.stockPicks().isEmpty();
        boolean hasVerifiedPicks = hasPicks && response.stockPicks().stream()
            .anyMatch(pick -> AnalysisOutcome.isVerifiedPick(pick, clock.instant(), Long.MAX_VALUE));
        List<ConditionSignalDto> signals = toSignals(section, response);
        String asOf = response != null && response.updatedAt() != null ? response.updatedAt() : nowKst();
        String sourceStatus = hasPicks && !hasVerifiedPicks ? "LEGACY_UNVERIFIED" : hasPicks
            ? stale ? "STALE_CACHE" : "PRECOMPUTED"
            : "DATA_UNAVAILABLE";

        return new ConditionSectionResponse(
            section.responseKey(),
            section.slug(),
            section.title(),
            section.legacyMode(),
            "/api/conditions/" + section.slug(),
            asOf,
            sourceStatus,
            signals,
            latestAnalysis(section.legacyMode())
        );
    }

    private ConditionSectionResponse.LatestAnalysis latestAnalysis(String mode) {
        if (conditionRunService == null) return null;
        return conditionRunService.latestCompletedAttempt(mode)
            .map(attempt -> new ConditionSectionResponse.LatestAnalysis(attempt.checkedAt().toString(), attempt.outcome(),
                attempt.agentsUsed(), attempt.agentsSucceeded(), attempt.publishedCount()))
            .orElse(null);
    }

    private ConditionSectionResponse alertsSection(ConditionSectionResponse... sections) {
        Instant now = clock.instant();
        LocalDate today = now.atZone(KST).toLocalDate();
        String asOf = KST_FORMATTER.format(now);
        List<ConditionSignalDto> candidates = new ArrayList<>();
        String sourceStatus = "PRECOMPUTED";
        for (var section : sections) {
            // A saved card can outlive its publication window. Never promote it to a new alert.
            if (!isAlertSource(section.sourceStatus())) continue;
            if (!today.toString().equals(section.asOf()) && !currentCapture(section.asOf(), today, now)) continue;
            for (var signal : section.signals()) {
                if (isClosingReference(signal) || !currentCapture(signal.capturedAt(), today, now)) continue;
                candidates.add(signal);
                if ("REALTIME_SCAN".equals(section.sourceStatus())) sourceStatus = "REALTIME_SCAN";
            }
        }
        Map<String, ConditionSignalDto> unique = new LinkedHashMap<>();
        candidates.stream()
            .filter(signal -> signal.stockName() != null && !signal.stockName().isBlank())
            .filter(signal -> !"관심종목".equals(signal.stockName()))
            .sorted(Comparator.comparingInt(ConditionSignalDto::finalScore).reversed())
            .forEach(signal -> unique.putIfAbsent(alertKey(signal), signal));

        List<ConditionSignalDto> alerts = new ArrayList<>();
        int rank = 1;
        for (ConditionSignalDto signal : unique.values()) {
            if (alerts.size() >= 3) break;
            alerts.add(toAlertSignal(signal, rank++));
        }

        return new ConditionSectionResponse(
            ConditionSection.ALERTS.responseKey(),
            ConditionSection.ALERTS.slug(),
            ConditionSection.ALERTS.title(),
            "ALERTS",
            "/api/conditions/alerts",
            alerts.stream().findFirst().map(ConditionSignalDto::capturedAt).orElse(asOf),
            alerts.isEmpty() ? "READY" : sourceStatus,
            alerts
        );
    }

    private static boolean isAlertSource(String status) {
        return switch (status == null ? "" : status) {
            case "PRECOMPUTED", "REALTIME_SCAN", "LEADER_SCAN", "ENGINE_SIGNAL",
                 JonggaPrecloseScanner.POSITIVE, JonggaPrecloseScanner.PARTIAL, JonggaPrecloseScanner.LAST -> true;
            default -> false;
        };
    }

    private static boolean currentCapture(String value, LocalDate today, Instant now) {
        if (value == null) return false;
        try {
            Instant captured = Instant.parse(value);
            return !captured.isAfter(now) && today.equals(captured.atZone(KST).toLocalDate());
        } catch (DateTimeParseException ignored) {
            return false;
        }
    }

    private static boolean isClosingReference(ConditionSignalDto signal) {
        return JonggaPrecloseScanner.WATCH_CANDIDATE.equals(signal.status()) || JonggaPrecloseScanner.RANK_CANDIDATE.equals(signal.status());
    }

    private ConditionCaptureTimesResponse captureTimesResponse(String endpoint,
                                                              String asOf,
                                                              String sourceStatus,
                                                              List<ConditionSectionResponse> sections) {
        List<ConditionCaptureTimeDto> captures = new ArrayList<>();
        for (ConditionSectionResponse section : sections) {
            if (section == null || section.signals() == null || JonggaPrecloseScanner.REPLAY.equals(section.sourceStatus())) continue;
            boolean daily = ConditionSection.PULLBACK.responseKey().equals(section.key());
            for (ConditionSignalDto signal : section.signals()) {
                if (isClosingReference(signal)) continue;
                String capturedAt = daily ? signal.capturedAt() : normalizeDisplay(signal.capturedAt(), section.asOf());
                if (daily && (capturedAt == null || capturedAt.isBlank())) continue;
                captures.add(new ConditionCaptureTimeDto(
                    section.key(),
                    section.slug(),
                    section.title(),
                    section.mode(),
                    signal.rank(),
                    signal.stockName(),
                    signal.stockCode(),
                    capturedAt,
                    daily ? "" : formatCapturedTime(capturedAt),
                    section.sourceStatus()
                ));
            }
        }

        return new ConditionCaptureTimesResponse(
            asOf,
            endpoint,
            sourceStatus,
            captures.size(),
            captures
        );
    }

    private String formatCapturedTime(String capturedAt) {
        if (capturedAt == null || capturedAt.isBlank()) return "";
        try {
            return OffsetDateTime.parse(capturedAt)
                .atZoneSameInstant(KST)
                .format(CAPTURE_TIME_FORMATTER);
        } catch (Exception ignored) {
            try {
                return Instant.parse(capturedAt)
                    .atZone(KST)
                    .format(CAPTURE_TIME_FORMATTER);
            } catch (Exception ignoredAgain) {
                return "";
            }
        }
    }

    private Optional<ShortTermRealtimeScanner.ScanSnapshot> latestShortTermRealtime() {
        if (shortTermRealtimeScanner == null) return Optional.empty();
        try {
            Optional<ShortTermRealtimeScanner.ScanSnapshot> snapshot = shortTermRealtimeScanner.latestFresh();
            return snapshot == null ? Optional.empty() : snapshot;
        } catch (Exception ignored) {
            return Optional.empty();
        }
    }

    private Optional<LeaderConditionEngine.LeaderSnapshot> latestLeaderSnapshot() {
        if (leaderConditionEngine == null) return Optional.empty();
        try {
            Optional<LeaderConditionEngine.LeaderSnapshot> snapshot = leaderConditionEngine.latestFresh();
            return snapshot == null ? Optional.empty() : snapshot;
        } catch (Exception ignored) {
            return Optional.empty();
        }
    }

    private String alertSourceStatus(ConditionSectionResponse... sections) {
        boolean stale = false;
        for (ConditionSectionResponse section : sections) {
            if (section == null) continue;
            if ("REALTIME_SCAN".equals(section.sourceStatus())) return "REALTIME_SCAN";
            if ("STALE_CACHE".equals(section.sourceStatus())) stale = true;
        }
        return stale ? "STALE_CACHE" : "PRECOMPUTED";
    }

    private ConditionSignalDto toAlertSignal(ConditionSignalDto signal, int rank) {
        String condition = alertConditionLabel(signal);
        String summary = condition + " - " + signal.stockName();
        if (signal.currentPrice() != null && !signal.currentPrice().isBlank() && !"-".equals(signal.currentPrice())) {
            summary += " 현재가 " + signal.currentPrice();
        }
        if ("BREAKOUT".equals(signal.mode())) {
            Optional<ConditionCheck> dailyChange = signal.conditionChecks().stream()
                .filter(check -> ConditionCheck.BREAKOUT_DAILY_CHANGE_CHECK.equals(check.id())
                    && check.observedAt() != null && check.observedValue() != null && check.source() != null
                    && ("PASS".equals(check.status()) || "FAIL".equals(check.status())))
                .findFirst();
            if (dailyChange.isPresent()) {
                ConditionCheck observation = dailyChange.get();
                summary += ", " + observation.source() + " 당일 등락률 " + observation.observedValue();
            }
        }
        if (signal.summary() != null && !signal.summary().isBlank()) {
            summary += ". " + signal.summary();
        }

        List<String> evidence = new ArrayList<>();
        evidence.add(condition);
        evidence.add("조건검색 TOP3 진입");
        if (signal.evidence() != null) evidence.addAll(signal.evidence());

        return new ConditionSignalDto(
            ConditionSection.ALERTS.responseKey(),
            "ALERTS",
            rank,
            signal.stockName(),
            signal.stockCode(),
            condition,
            normalizeDisplay(signal.currentPrice(), "-"),
            "새 알림",
            "",
            "앱",
            "새 알림",
            signal.ruleScore(),
            signal.aiScore(),
            signal.finalScore(),
            summary,
            evidence,
            List.of("알림은 투자 지시가 아닌 조건 충족 안내입니다.", "포착 이후 가격 변동성이 커질 수 있습니다."),
            normalizeDisplay(signal.invalidation(), "사용자 알림 조건 해제"),
            signal.capturedAt()
        );
    }

    private String alertConditionLabel(ConditionSignalDto signal) {
        String mode = signal.mode() == null ? "" : signal.mode();
        return switch (mode) {
            case "BREAKOUT" -> "단타 포착";
            case "REVERSAL_EDGE" -> "스윙 포착";
            case "FLOW_LEADER" -> "주도주 포착";
            case "CATALYST_BURST" -> "테마주 포착";
            case "JONGGA_V2" -> "종가매매 포착";
            default -> "조건 포착";
        };
    }

    private ConditionSectionResponse closingBetSection() {
        JsonNode latest = jonggaV2SearchService == null ? null : jonggaV2SearchService.latest();
        if (latest == null || !latest.path("signals").isArray() || latest.hasNonNull("message")) {
            return closingArchiveResponse("", List.of());
        }
        Instant now = clock.instant();
        LocalDate session = closingSession(latest.path("date").asText(""));
        if (session == null || session.isAfter(now.atZone(KST).toLocalDate())) {
            return closingArchiveResponse("", List.of());
        }
        if (captures != null) captures.record("source", "JONGGA_V2", "pool", now, latest);

        OffsetDateTime updated = closingTimestamp(latest.path("updated_at").asText(""), session, now);
        Instant captureLimit = updated == null ? now : updated.toInstant();
        List<ConditionSignalDto> signals = new ArrayList<>();
        for (JsonNode signal : latest.path("signals")) {
            if (liquidity == null && signals.size() == 3) break;
            String rowDate = signal.path("signal_date").asText("");
            if (!rowDate.isBlank() && !session.equals(closingSession(rowDate))) continue;
            OffsetDateTime captured = closingTimestamp(signal.path("captured_at").asText(""), session, captureLimit);
            signals.add(toClosingBetSignal(signal, signals.size() + 1, session, closingTimeOrDate(captured, session)));
        }
        return closingArchiveResponse(closingTimeOrDate(updated, session), signals);
    }

    private static ConditionSectionResponse closingArchiveResponse(String asOf, List<ConditionSignalDto> signals) {
        return new ConditionSectionResponse(
            ConditionSection.CLOSING_BET.responseKey(),
            ConditionSection.CLOSING_BET.slug(),
            ConditionSection.CLOSING_BET.title(),
            ConditionSection.CLOSING_BET.legacyMode(),
            "/api/conditions/" + ConditionSection.CLOSING_BET.slug(),
            asOf,
            signals.isEmpty() ? "DATA_UNAVAILABLE" : "PRECOMPUTED",
            signals
        );
    }

    private ConditionSignalDto toClosingBetSignal(JsonNode signal, int rank, LocalDate session, String capturedAt) {
        int score = signal.path("score").path("total").asInt(70);
        String entry = formatNumber(signal.path("entry_price").asLong(signal.path("current_price").asLong(0)));
        String current = formatNumber(signal.path("current_price").asLong(signal.path("entry_price").asLong(0)));
        String target = formatNumber(signal.path("target_price").asLong(0));
        String stop = formatNumber(signal.path("stop_price").asLong(0));
        String grade = signal.path("grade").asText("포착");
        String stockName = normalizeDisplay(signal.path("stock_name").asText(""), "종가 후보");
        String summary = normalizeDisplay(
            signal.path("score").path("llm_reason").asText(""),
            firstNewsTitle(signal.path("news_items"), stockName + " 종가매매 조건검색 후보입니다.")
        );

        return new ConditionSignalDto(
            ConditionSection.CLOSING_BET.responseKey(),
            ConditionSection.CLOSING_BET.legacyMode(),
            rank,
            stockName,
            signal.path("stock_code").asText(""),
            entry,
            current,
            target,
            stop,
            calculateReturn(entry, target),
            grade,
            score,
            score,
            score,
            summary,
            closingBetEvidence(signal),
            List.of("종가 변동성", "익일 갭 리스크", "거래대금 급감"),
            "종가 기준 진입가 이탈, 거래대금 둔화, 뉴스 모멘텀 약화",
            capturedAt,
            ConditionCheck.withDailyChange("JONGGA_V2",
                signal.path("change_pct").isNumber() ? signal.path("change_pct").asDouble() : null,
                "종가매매 V2 저장 시세",
                session.toString())
        );
    }

    private List<String> closingBetEvidence(JsonNode signal) {
        List<String> evidence = new ArrayList<>();
        evidence.add("종가매매 V2");
        String grade = signal.path("grade").asText("");
        if (!grade.isBlank()) evidence.add("등급 " + grade);
        String market = signal.path("market").asText("");
        if (!market.isBlank()) evidence.add(market);
        signal.path("themes").forEach(theme -> {
            String value = theme.asText("");
            if (!value.isBlank()) evidence.add(value);
        });
        if (signal.path("foreign_5d").asLong(0) > 0) evidence.add("외국인 5일 순매수");
        if (signal.path("inst_5d").asLong(0) > 0) evidence.add("기관 5일 순매수");
        return evidence;
    }

    private static String firstNewsTitle(JsonNode newsItems, String fallback) {
        if (newsItems != null && newsItems.isArray() && newsItems.size() > 0) {
            String title = newsItems.get(0).path("title").asText("");
            if (!title.isBlank()) return title;
        }
        return fallback;
    }

    private static LocalDate closingSession(String date) {
        String normalized = date.trim();
        try {
            return normalized.length() == 8 ? LocalDate.parse(normalized, DateTimeFormatter.BASIC_ISO_DATE) : LocalDate.parse(normalized);
        } catch (DateTimeParseException ignored) {
            return null;
        }
    }

    private static OffsetDateTime closingTimestamp(String timestamp, LocalDate session, Instant limit) {
        if (timestamp.isBlank()) return null;
        try {
            OffsetDateTime observed = OffsetDateTime.parse(timestamp).atZoneSameInstant(KST).toOffsetDateTime();
            return session.equals(observed.toLocalDate()) && !observed.toInstant().isAfter(limit) ? observed : null;
        } catch (DateTimeParseException ignored) {
            return null;
        }
    }

    private static String closingTimeOrDate(OffsetDateTime timestamp, LocalDate session) {
        return timestamp == null ? session.toString() : KST_FORMATTER.format(timestamp);
    }

    private static String formatNumber(long value) {
        if (value <= 0) return "-";
        return String.format(Locale.KOREA, "%,d", value);
    }

    private String alertKey(ConditionSignalDto signal) {
        if (signal.stockCode() != null && !signal.stockCode().isBlank()) return signal.stockCode();
        return signal.stockName();
    }

    private List<ConditionSignalDto> toSignals(ConditionSection section, AnalysisResponse response) {
        List<StockPick> picks = response != null && response.stockPicks() != null
            ? response.stockPicks()
            : List.of();

        if (picks.isEmpty()) return List.of();

        List<StockPick> eligiblePicks = picks.stream()
            // Proven historical rows retain STALE_CACHE; absent or invalid provenance cannot become signals.
            .filter(pick -> AnalysisOutcome.isVerifiedPick(pick, clock.instant(), Long.MAX_VALUE))
            .filter(pick -> isEligiblePick(section, pick))
            .limit(liquidity == null ? 3 : Long.MAX_VALUE)
            .toList();

        List<ConditionSignalDto> signals = new ArrayList<>();
        for (int i = 0; i < eligiblePicks.size(); i++) {
            StockPick pick = eligiblePicks.get(i);
            long price = parseLongPrice(pick.currentPrice());
            String currentPrice = price > 0 ? formatLongPrice(price) : "-";
            String targetPrice = ensureValidTargetPrice(
                section,
                currentPrice,
                normalizeDisplay(pick.targetPrice(), "-")
            );
            String stopLoss = ensureValidStopLoss(
                section,
                currentPrice,
                normalizeDisplay(pick.stopLoss(), "-")
            );
            String maxReturnPct = calculateReturn(currentPrice, targetPrice);
            int aiScore = response.consensus() != null && response.consensus().stocks() != null
                ? response.consensus().stocks().stream()
                    .filter(stock -> pick.code().equals(stock.code()))
                    .mapToInt(stock -> Math.max(0, Math.min(100, stock.consensusScore())))
                    .findFirst().orElse(0)
                : 0;

            signals.add(new ConditionSignalDto(
                section.responseKey(),
                section.legacyMode(),
                i + 1,
                normalizeDisplay(pick.name(), "포착 종목"),
                normalizeDisplay(pick.code(), ""),
                currentPrice,
                currentPrice,
                targetPrice,
                stopLoss,
                maxReturnPct,
                normalizeStatus(pick.action()),
                0, // Stored AI picks do not contain a measured deterministic rule score.
                aiScore,
                aiScore,
                normalizeDisplay(pick.reason(), section.title() + " 조건검색에 포착된 후보입니다."),
                evidenceFor(section),
                riskFlagsFor(section),
                invalidationFor(section),
                response.updatedAt()
            ));
        }
        return signals;
    }

    private boolean isEligiblePick(ConditionSection section, StockPick pick) {
        if (pick == null || pick.code() == null || !pick.code().matches("\\d{6}")) return false;
        if (section == ConditionSection.SHORT_TERM) {
            return StockUniverseFilters.isKoreanSpotEquity(pick.name(), pick.code());
        }
        return pick.name() != null
            && !pick.name().isBlank()
            && !StockUniverseFilters.isExchangeTradedProductName(pick.name());
    }

    private List<ConditionSignalDto> fallbackSignals(ConditionSection section) {
        return switch (section) {
            case SHORT_TERM -> List.of(
                fallback(section, 1, "로보티즈", "108490", "31,200", "34,350", "+10.09%", "포착",
                    "거래량과 장중 가격 반응이 동시에 붙은 단타 후보입니다."),
                fallback(section, 2, "디아이", "003160", "7,120", "7,510", "+5.53%", "관찰",
                    "단기 거래대금 증가와 변동성 확대가 확인된 후보입니다."),
                fallback(section, 3, "한미반도체", "042700", "139,000", "145,300", "+4.66%", "관찰",
                    "시장 관심 섹터 내에서 단기 강도가 유지되는 후보입니다.")
            );
            case SWING -> List.of(
                fallback(section, 1, "현대무벡스", "319400", "31,800", "35,000", "+10.06%", "관찰",
                    "추세 회복과 눌림목 이후 반등 가능성을 점검하는 스윙 후보입니다."),
                fallback(section, 2, "범한퓨얼셀", "382900", "32,500", "38,000", "+16.92%", "1차",
                    "며칠 보유 관점에서 변동성과 재료 지속성을 함께 봐야 하는 후보입니다."),
                fallback(section, 3, "디앤디파마텍", "347850", "78,000", "86,000", "+10.26%", "보유",
                    "추세 유지 여부를 목표구간과 함께 확인할 후보입니다.")
            );
            case LEADERS -> List.of(
                fallback(section, 1, "알테오젠", "196170", "1,230억", "+12.4%", "+12.4%", "강",
                    "거래대금과 시장 관심이 집중되는 주도주 후보입니다."),
                fallback(section, 2, "한화오션", "042660", "980억", "+8.7%", "+8.7%", "중",
                    "섹터 대표성과 거래대금 유입을 같이 확인할 후보입니다."),
                fallback(section, 3, "에코프로", "086520", "760억", "+6.2%", "+6.2%", "중",
                    "시장 중심 테마 안에서 상대강도 확인이 필요한 후보입니다.")
            );
            case THEMES -> List.of(
                fallback(section, 1, "반도체", "THEME", "한미반도체", "+8.2%", "+8.2%", "강",
                    "공시, 뉴스, 가격 반응이 함께 확인되는 테마 후보입니다."),
                fallback(section, 2, "로봇", "THEME", "로보티즈", "+5.1%", "+5.1%", "중",
                    "테마 확산 여부와 대장주 지속성을 확인할 후보입니다."),
                fallback(section, 3, "방산", "THEME", "한화에어로", "+4.7%", "+4.7%", "중",
                    "정책/수주 모멘텀과 가격 반응을 같이 점검할 후보입니다.")
            );
            default -> List.of();
        };
    }

    private ConditionSignalDto fallback(ConditionSection section, int rank, String name, String code,
                                        String capturePrice, String highPrice, String maxReturnPct,
                                        String status, String summary) {
        int score = Math.max(60, 90 - (rank * 6));
        return new ConditionSignalDto(
            section.responseKey(),
            section.legacyMode(),
            rank,
            name,
            code,
            capturePrice,
            capturePrice,
            highPrice,
            "",
            maxReturnPct,
            status,
            score,
            score - 3,
            score,
            summary,
            evidenceFor(section),
            riskFlagsFor(section),
            invalidationFor(section),
            nowKst()
        );
    }

    private List<String> riskFlagsFor(ConditionSection section) {
        return switch (section) {
            case SHORT_TERM -> List.of("거래량 급감", "돌파 실패", "거래원 매수 우위 약화", "추격 매수 주의");
            case SWING -> List.of("눌림목 이탈", "추세 훼손", "주도 섹터 약화", "공시/실적 리스크");
            case LEADERS -> List.of("거래대금 급감", "외국인/기관 수급 이탈", "섹터 강도 약화", "시장 조정");
            case THEMES -> List.of("재료 소멸", "관련주 동반 반응 약화", "대장주 교체", "테마 과열");
            default -> List.of("조건 변경 가능");
        };
    }

    private List<String> evidenceFor(ConditionSection section) {
        return switch (section) {
            case SHORT_TERM -> List.of(
                "거래량 급증",
                "돌파",
                "상승률",
                "장중 강도",
                "실시간조회/거래량/거래대금/거래원 매수 순위"
            );
            case SWING -> List.of(
                "눌림목",
                "추세 유지",
                "목표구간",
                "리스크 점검",
                "주도주 섹터",
                "대장주"
            );
            case LEADERS -> List.of(
                "거래대금",
                "외국인/기관 수급",
                "섹터 강도",
                "거래량 상위",
                "거래대금 상위"
            );
            case THEMES -> List.of(
                "DART/뉴스 재료",
                "관련 종목 가격 반응",
                "대장주 판별",
                "대장주"
            );
            case CLOSING_BET -> List.of(
                "종가매매 V2",
                "뉴스",
                "거래대금",
                "차트",
                "수급",
                "등급"
            );
            default -> List.of("조건검색 섹션 진입", "목표 조건 도달", "알림 후보");
        };
    }

    private String invalidationFor(ConditionSection section) {
        return switch (section) {
            case SHORT_TERM -> "돌파 가격 이탈, 장중 강도 약화, 거래량/거래대금 급감";
            case SWING -> "눌림목 지지선 이탈, 추세선 훼손, 주도 섹터 약화";
            case LEADERS -> "외국인/기관 수급 이탈, 거래대금 감소, 섹터 강도 하락";
            case THEMES -> "DART/뉴스 재료 소멸, 관련주 동반 반응 약화, 대장주 교체";
            case CLOSING_BET -> "종가 기준 진입가 이탈, 거래대금 둔화, 뉴스 모멘텀 약화";
            default -> "사용자 알림 조건 해제";
        };
    }

    private String nowKst() {
        return KST_FORMATTER.format(clock.instant());
    }

    private static String normalizeDisplay(String value, String fallback) {
        return value == null || value.isBlank() ? fallback : value;
    }

    private static String normalizeStatus(String action) {
        if (action == null || action.isBlank()) return "포착";
        if (action.contains("매도")) return "주의";
        if (action.contains("관망")) return "관찰";
        return action;
    }

    private static String extractAgentPrice(AnalysisResponse response, StockPick pick, boolean stopLoss) {
        if (response == null || response.finalContent() == null || pick == null) return "";
        String content = response.finalContent();
        int start = findStockSectionStart(content, pick);
        if (start < 0) return "";
        String section = content.substring(start, Math.min(content.length(), start + 1800));
        Pattern pattern = stopLoss
            ? Pattern.compile("(?:손절가|손절)\\s*[:：]?\\s*([0-9][0-9,]{2,})\\s*원?")
            : Pattern.compile("(?:1차\\s*)?목표(?:가|구간)?\\s*[:：]?\\s*([0-9][0-9,]{2,})\\s*원?");
        Matcher matcher = pattern.matcher(section);
        return matcher.find() ? matcher.group(1) : "";
    }

    private static int findStockSectionStart(String content, StockPick pick) {
        String name = pick.name();
        if (name != null && !name.isBlank()) {
            int index = content.indexOf(name);
            if (index >= 0) return index;
        }
        String code = pick.code();
        if (code != null && !code.isBlank()) {
            int index = content.indexOf(code);
            if (index >= 0) return index;
        }
        return -1;
    }

    private static String firstNonBlank(String first, String second) {
        return first != null && !first.isBlank() ? first : second;
    }

    private static String ensureValidTargetPrice(ConditionSection section, String currentPrice, String targetPrice) {
        long current = parseLongPrice(currentPrice);
        long target = parseLongPrice(targetPrice);
        return current > 0 && target > current ? formatLongPrice(target) : "-";
    }

    private static String ensureValidStopLoss(ConditionSection section, String currentPrice, String stopLoss) {
        long current = parseLongPrice(currentPrice);
        long stop = parseLongPrice(stopLoss);
        return current > 0 && stop > 0 && stop < current ? formatLongPrice(stop) : "-";
    }

    private static long roundUpToTick(long price) {
        long tick = tickSize(price);
        return ((price + tick - 1) / tick) * tick;
    }

    private static long roundDownToTick(long price) {
        long tick = tickSize(price);
        return (price / tick) * tick;
    }

    private static long tickSize(long price) {
        if (price < 2_000) return 1;
        if (price < 5_000) return 5;
        if (price < 20_000) return 10;
        if (price < 50_000) return 50;
        if (price < 200_000) return 100;
        if (price < 500_000) return 500;
        return 1_000;
    }

    private static String formatLongPrice(long price) {
        return String.format(Locale.KOREA, "%,d", price);
    }

    private static String calculateReturn(String base, String high) {
        long basePrice = parseLongPrice(base);
        long highPrice = parseLongPrice(high);
        if (basePrice <= 0 || highPrice <= 0) return "-";
        return formatPercent(((double) highPrice - basePrice) / basePrice * 100.0);
    }

    private static long parseLongPrice(String value) {
        if (value == null || !value.trim().matches("(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)\\s*원?")) return 0;
        try {
            return Math.max(0, Long.parseLong(value.trim().replace(",", "").replace("원", "").trim()));
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private static double parsePercent(String value) {
        if (value == null) return Double.NaN;
        String normalized = value.replace("%", "").replace("+", "").trim();
        if (normalized.isBlank() || "-".equals(normalized)) return Double.NaN;
        try {
            return Double.parseDouble(normalized);
        } catch (NumberFormatException ignored) {
            return Double.NaN;
        }
    }

    private static String formatPercent(double value) {
        if (Double.isNaN(value)) return "-";
        return String.format(Locale.KOREA, "%+.2f%%", value);
    }
}
