package com.bitman.justbuy.service;

import com.bitman.justbuy.dto.condition.ConditionCheck;
import com.bitman.justbuy.dto.condition.ConditionSection;
import com.bitman.justbuy.dto.condition.ConditionSectionResponse;
import com.bitman.justbuy.dto.condition.ConditionSignalDto;
import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.bitman.justbuy.util.StockUniverseFilters;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.function.LongSupplier;
import java.util.stream.Collectors;

/** Independent, bounded, read-only KRX scan completed before the closing call auction. */
@Component
@ConditionalOnProperty(name = "bitman.jongga.preclose.enabled", havingValue = "true", matchIfMissing = true)
public class JonggaPrecloseScanner {
    static final int SCHEMA_VERSION = 1;
    static final String STRATEGY_VERSION = "KRX_PRECLOSE_V4";
    static final String WATCH_STRATEGY_VERSION = "KRX_PRECLOSE_V3";
    static final String RELAXED_STRATEGY_VERSION = "KRX_PRECLOSE_V2";
    static final String LEGACY_STRATEGY_VERSION = "KRX_PRECLOSE_V1";
    static final String WATCH_CANDIDATE = "마감 전 관찰 후보";
    static final String RANK_CANDIDATE = "마감 전 순위 후보";
    static final String POSITIVE = "CLOSING_PRECLOSE";
    static final String EMPTY = "CLOSING_PRECLOSE_EMPTY";
    static final String PARTIAL = "CLOSING_PRECLOSE_PARTIAL";
    static final String UNAVAILABLE = "CLOSING_PRECLOSE_UNAVAILABLE";
    static final String LAST = "CLOSING_PRECLOSE_LAST";
    static final String LAST_EMPTY = "CLOSING_PRECLOSE_LAST_EMPTY";
    static final String REPLAY = "CLOSING_PRECLOSE_REPLAY";
    static final String WAITING = "CLOSING_PRECLOSE_WAITING";
    static final String DELAYED = "CLOSING_PRECLOSE_DELAYED";
    static final String RETAINED = "CLOSING_PRECLOSE_RETAINED";
    private static final Set<String> STATUSES = Set.of(POSITIVE, EMPTY, PARTIAL, UNAVAILABLE, LAST, LAST_EMPTY);
    private static final Logger log = LoggerFactory.getLogger(JonggaPrecloseScanner.class);
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final DateTimeFormatter KST_TIME = DateTimeFormatter.ISO_OFFSET_DATE_TIME.withZone(KST);
    // TOP3 must be out before 15:00 so members can act before the close (was 15:06~15:18, now the same cadence 25 minutes earlier).
    private static final LocalTime SCAN_START = LocalTime.of(14, 40);
    private static final LocalTime AUCTION_START = LocalTime.of(15, 20);
    private static final LocalTime FIRST_SCAN = LocalTime.of(14, 41);
    private static final LocalTime FINAL_SCAN = LocalTime.of(14, 51);
    private static final LocalTime RECOVERY_SCAN = LocalTime.of(14, 53);
    private static final LocalTime REGULAR_CLOSE = LocalTime.of(15, 30);
    private static final long SCAN_GRACE_SECONDS = 75;
    private static final Set<String> RANKING_SOURCES = Set.of("TURNOVER", "FOREIGN_NET_BUY", "VOLUME", "GAINERS");
    private static final int TURNOVER_RANK_LIMIT = 30;
    private static final int FLOW_RANK_LIMIT = 40;
    private static final int GENERAL_RANK_LIMIT = 80;
    private static final int EVIDENCE_LIMIT = 32;
    private static final int DISPLAY_LIMIT = 3;
    private static final Duration SCAN_BUDGET = Duration.ofSeconds(60);
    private static final long MIN_CANDIDATE_NANOS = Duration.ofSeconds(2).toNanos();

    private record ScanRun(Instant started, long startedNanos) {
        long deadline() { return startedNanos + SCAN_BUDGET.toNanos(); }
        boolean recovery() { return !started.atZone(KST).toLocalTime().isBefore(RECOVERY_SCAN); }
    }

    private record Ranking(String source, KisApiService.SourceBatch<KisApiService.RankedStock> batch) {}
    private record RankedCandidate(KisApiService.RankedStock stock, double change, String source, Instant fetchedAt) {}
    private record EvaluatedSignal(Assessment assessment, JonggaPrecloseStrategy.Judgement judgement) {}
    private record Selection(List<EvaluatedSignal> rows, int strict, Integer relaxed, Integer watch, Integer ranked) {}
    record RankingCoverage(String source, Instant fetchedAt, int rowsReceived, boolean used, boolean complete) {}
    record Assessment(String stockCode, String stockName, Double dayChangePct,
                      JonggaPrecloseKisSource.Observation observation, JonggaPrecloseStrategy.Judgement judgement,
                      String rankingSource, Instant rankingFetchedAt) {}
    record Snapshot(int schemaVersion, String strategy, LocalDate date, Instant minuteCutoff, Instant rankingFetchedAt,
                    Instant publishedAt, String status, boolean rankingComplete, int rankingCount, int consideredCount,
                    List<Assessment> assessments, List<ConditionSignalDto> signals, Integer candidateCount,
                    List<RankingCoverage> rankingCoverage, Integer strictMatchCount, Integer relaxedMatchCount,
                    Integer watchMatchCount, Integer rankMatchCount) {}

    private final KisApiService kis;
    private final JonggaPrecloseKisSource source;
    private final Clock clock;
    private final LongSupplier nanoTime;
    private LocalDate recoveryAttemptedOn;
    private final Set<LocalDate> excludedSessions;
    private final JonggaPrecloseSnapshotStore snapshots;
    private volatile Snapshot latest;
    private volatile LocalDate restoredDate;

    @Autowired
    public JonggaPrecloseScanner(KisApiService kis, JonggaPrecloseKisSource source, ObjectMapper mapper,
            @Value("${bitman.storage.data-dir:./data}") String dataDir,
            @Value("${bitman.jongga.preclose.excluded-sessions:2026-11-19}") String excludedSessions) {
        this(kis, source, mapper, Path.of(dataDir), Clock.systemUTC(), excludedSessions);
    }

    JonggaPrecloseScanner(KisApiService kis, JonggaPrecloseKisSource source, ObjectMapper mapper,
                         Path dataDir, Clock clock, String excludedSessions) {
        this(kis, source, mapper, dataDir, clock, excludedSessions, System::nanoTime);
    }

    JonggaPrecloseScanner(KisApiService kis, JonggaPrecloseKisSource source, ObjectMapper mapper,
                         Path dataDir, Clock clock, String excludedSessions, LongSupplier nanoTime) {
        this.kis = kis;
        this.source = source;
        this.clock = clock;
        this.nanoTime = nanoTime;
        this.excludedSessions = Arrays.stream(excludedSessions.split(",")).map(String::trim)
            .filter(value -> !value.isEmpty()).map(LocalDate::parse).collect(Collectors.toUnmodifiableSet());
        this.snapshots = new JonggaPrecloseSnapshotStore(dataDir.resolve("jongga-preclose"), mapper);
    }

    @Scheduled(cron = "${bitman.jongga.preclose.cron:10 41,46,51,53 14 * * MON-FRI}", zone = "Asia/Seoul",
        scheduler = "jonggaPrecloseScheduler")
    public synchronized void scheduledScan() {
        try {
            Instant now = clock.instant();
            var local = now.atZone(KST);
            if (!inScanWindow(now, local.toLocalDate())) return;
            if (!local.toLocalTime().isBefore(RECOVERY_SCAN)) {
                LocalDate date = local.toLocalDate();
                Snapshot view = current(date);
                // A persisted recovery (even an empty one) also prevents duplicate calls after a restart.
                boolean attempted = date.equals(recoveryAttemptedOn) || view != null
                    && !view.minuteCutoff().atZone(KST).toLocalTime().isBefore(RECOVERY_SCAN);
                if (attempted || fullFinalScan(view)) {
                    log.info("[JonggaPreclose] recovery skipped date={} reason={}", date, attempted ? "already_attempted" : "complete_top3");
                    return;
                }
                recoveryAttemptedOn = date;
            }
            scanNow();
        } catch (RuntimeException error) {
            log.warn("[JonggaPreclose] scan failed: {}", error.getClass().getSimpleName());
        }
    }

    synchronized void scanNow() {
        Instant started = clock.instant();
        LocalDate date = started.atZone(KST).toLocalDate();
        if (!inScanWindow(started, date)) return;

        var run = new ScanRun(started, nanoTime.getAsLong());
        long deadline = run.deadline();
        var rankings = List.of(
            new Ranking("TURNOVER", kis.fetchRealtimeTurnoverRankingSnapshot(TURNOVER_RANK_LIMIT, deadline)),
            new Ranking("FOREIGN_NET_BUY", kis.fetchForeignNetBuyRankingSnapshot(FLOW_RANK_LIMIT, deadline)),
            new Ranking("VOLUME", kis.fetchRealtimeVolumeRankingSnapshot(GENERAL_RANK_LIMIT, deadline)),
            new Ranking("GAINERS", kis.fetchRealtimeGainersRankingSnapshot(GENERAL_RANK_LIMIT, deadline))
        );
        Instant cutoff = clock.instant();
        if (!inScanWindow(cutoff, date)) return;
        List<RankingCoverage> coverage = rankings.stream().map(ranking -> coverage(ranking, cutoff, date)).toList();
        Instant rankingAt = coverage.stream().filter(RankingCoverage::used)
            .map(RankingCoverage::fetchedAt).max(Comparator.naturalOrder()).orElse(null);
        int turnoverRankCount = coverage.getFirst().used() ? coverage.getFirst().rowsReceived() : 0;
        if (rankingAt == null) {
            publish(new Snapshot(SCHEMA_VERSION, STRATEGY_VERSION, date, cutoff, rankingAt, cutoff, UNAVAILABLE,
                false, 0, 0, List.of(), List.of(), 0, coverage, null, null, null, null),
                run, 0, false, deadline - nanoTime.getAsLong() <= 0);
            return;
        }

        List<RankedCandidate> candidates = rankedCandidates(rankings, coverage);
        int preferredCount = (int) candidates.stream().filter(candidate -> JonggaPrecloseStrategy.inGainBand(candidate.change())).count();
        boolean rankingsComplete = coverage.stream().allMatch(RankingCoverage::complete);
        boolean complete = rankingsComplete;
        boolean budgetStopped = false;
        List<Assessment> assessments = new ArrayList<>();
        int measuredForRanking = 0;
        for (int i = 0; i < Math.min(candidates.size(), EVIDENCE_LIMIT); i++) {
            if (i >= preferredCount && measuredForRanking >= DISPLAY_LIMIT) break;
            // KIS daily evidence cannot start with less than two seconds left.
            budgetStopped = deadline - nanoTime.getAsLong() < MIN_CANDIDATE_NANOS;
            if (budgetStopped || !inScanWindow(clock.instant(), date)) {
                complete = false;
                break;
            }
            var candidate = candidates.get(i);
            var row = candidate.stock();
            var observation = source.load(row.code(), cutoff, deadline).orElse(null);
            if (!usable(observation, cutoff, clock.instant(), date)) {
                complete = false;
                assessments.add(new Assessment(row.code(), row.name(), candidate.change(), null, null,
                    candidate.source(), candidate.fetchedAt()));
                continue;
            }
            var judgement = JonggaPrecloseStrategy.evaluate(observation.facts(), candidate.change(), cutoff);
            complete &= judgement.complete();
            if (JonggaPrecloseStrategy.evaluate(observation.facts(), candidate.change(), cutoff, JonggaPrecloseStrategy.Profile.RANK).eligible())
                measuredForRanking++;
            assessments.add(new Assessment(row.code(), row.name(), candidate.change(), observation, judgement,
                candidate.source(), candidate.fetchedAt()));
        }

        boolean evidenceLimited = preferredCount > EVIDENCE_LIMIT
            || (assessments.size() == EVIDENCE_LIMIT && candidates.size() > EVIDENCE_LIMIT && measuredForRanking < DISPLAY_LIMIT);
        if (evidenceLimited) complete = false;
        var selected = select(assessments, cutoff);
        Instant publishedAt = clock.instant();
        if (!inScanWindow(publishedAt, date)) return;
        List<ConditionSignalDto> signals = signals(selected.rows(), cutoff, publishedAt, false);
        boolean anyMeasured = assessments.stream().anyMatch(row -> row.judgement() != null);
        String status = complete ? (signals.isEmpty() ? EMPTY : POSITIVE)
            : (!signals.isEmpty() || anyMeasured ? PARTIAL : UNAVAILABLE);
        publish(new Snapshot(SCHEMA_VERSION, STRATEGY_VERSION, date, cutoff, rankingAt, publishedAt, status,
            rankingsComplete, turnoverRankCount, assessments.size(), List.copyOf(assessments), List.copyOf(signals),
            Math.max(preferredCount, assessments.size()), coverage, selected.strict(), selected.relaxed(), selected.watch(), selected.ranked()),
            run, preferredCount, evidenceLimited, budgetStopped);
    }

    private RankingCoverage coverage(Ranking ranking, Instant cutoff, LocalDate date) {
        var batch = ranking.batch();
        Instant fetchedAt = batch == null ? null : batch.fetchedAt();
        boolean used = fetchedAt != null && !fetchedAt.isBefore(cutoff.minusSeconds(90))
            && !fetchedAt.isAfter(cutoff) && inScanWindow(fetchedAt, date);
        boolean complete = used && batch.complete() && batch.rows().stream().noneMatch(row ->
            StockUniverseFilters.isKoreanSpotEquity(row.name(), row.code()) && changePct(row.changeRate()) == null);
        return new RankingCoverage(ranking.source(), fetchedAt, batch == null ? 0 : batch.rows().size(), used, complete);
    }

    private static List<RankedCandidate> rankedCandidates(List<Ranking> rankings, List<RankingCoverage> coverage) {
        var unique = new LinkedHashMap<String, RankedCandidate>();
        int maxRank = coverage.stream().filter(RankingCoverage::used).mapToInt(RankingCoverage::rowsReceived).max().orElse(0);
        // Interleave rank positions so that late sources can still contribute within the evidence budget.
        for (int position = 0; position < maxRank; position++) {
            for (int i = 0; i < rankings.size(); i++) {
                var report = coverage.get(i);
                if (!report.used() || position >= report.rowsReceived()) continue;
                var stock = rankings.get(i).batch().rows().get(position);
                if (!StockUniverseFilters.isKoreanSpotEquity(stock.name(), stock.code())) continue;
                Double change = changePct(stock.changeRate());
                if (change == null) continue;
                var candidate = new RankedCandidate(stock, change, report.source(), report.fetchedAt());
                unique.merge(stock.code(), candidate, (previous, fresh) ->
                    fresh.fetchedAt().isAfter(previous.fetchedAt()) ? fresh : previous);
            }
        }
        return unique.values().stream().sorted(Comparator.comparing(candidate -> !JonggaPrecloseStrategy.inGainBand(candidate.change()))).toList();
    }

    Optional<ConditionSectionResponse> section() {
        Instant now = clock.instant();
        var local = now.atZone(KST);
        LocalDate date = local.toLocalDate();
        LocalTime time = local.toLocalTime();
        if (!regularSession(date)) return Optional.empty();
        if (time.isBefore(SCAN_START)) return Optional.of(response(WAITING, null, List.of()));
        Snapshot view = current(date);
        if (view == null || view.publishedAt().isAfter(now)) {
            String status = time.isBefore(FIRST_SCAN.plusSeconds(SCAN_GRACE_SECONDS)) ? WAITING : DELAYED;
            return Optional.of(response(status, null, List.of()));
        }
        if (view.signals().size() < DISPLAY_LIMIT && (PARTIAL.equals(view.status()) || UNAVAILABLE.equals(view.status()))) {
            var earlier = snapshots.read(date, snapshot -> snapshot.publishedAt().isBefore(view.publishedAt())
                && snapshot.signals().size() == DISPLAY_LIMIT);
            if (earlier.isPresent()) return Optional.of(retained(earlier.get()));
        }
        boolean auctionOrLater = !time.isBefore(AUCTION_START);
        boolean missedFinal = !time.isBefore(FINAL_SCAN.plusSeconds(SCAN_GRACE_SECONDS))
            && view.minuteCutoff().atZone(KST).toLocalTime().isBefore(FINAL_SCAN);
        if (missedFinal) return Optional.of(view.signals().isEmpty() ? response(DELAYED, null, List.of()) : retained(view));
        // A scan is overdue only while more scans are scheduled; after the final one the TOP3 stays up until the close.
        boolean scansPending = time.isBefore(FINAL_SCAN.plusSeconds(SCAN_GRACE_SECONDS));
        if (scansPending && view.publishedAt().isBefore(now.minus(Duration.ofMinutes(7)))) {
            return Optional.of(view.signals().size() == DISPLAY_LIMIT ? retained(view) : response(DELAYED, null, List.of()));
        }
        String status = view.status();
        if (auctionOrLater && POSITIVE.equals(status)) status = LAST;
        if (auctionOrLater && EMPTY.equals(status)) status = LAST_EMPTY;
        Instant asOf = view.publishedAt();
        List<ConditionSignalDto> signals = view.signals();
        if (!time.isBefore(REGULAR_CLOSE)) {
            Snapshot replaySource = view;
            if (signals.isEmpty() && !view.minuteCutoff().atZone(KST).toLocalTime().isBefore(RECOVERY_SCAN)) {
                replaySource = snapshots.read(date, snapshot -> !STRATEGY_VERSION.equals(snapshot.strategy())
                    && FINAL_SCAN.equals(snapshot.minuteCutoff().atZone(KST).toLocalTime().truncatedTo(ChronoUnit.MINUTES))).orElse(view);
            }
            var replay = replay(replaySource);
            if (!replay.isEmpty()) {
                status = REPLAY;
                asOf = replaySource.minuteCutoff();
                signals = replay;
            }
        }
        return Optional.of(response(status, asOf, signals));
    }

    private static boolean fullFinalScan(Snapshot view) {
        return view != null && POSITIVE.equals(view.status()) && view.signals().size() == DISPLAY_LIMIT
            && !view.minuteCutoff().atZone(KST).toLocalTime().isBefore(FINAL_SCAN);
    }

    private static ConditionSectionResponse retained(Snapshot earlier) {
        return response(RETAINED, earlier.publishedAt(), earlier.signals());
    }

    private static ConditionSectionResponse response(String status, Instant asOf, List<ConditionSignalDto> signals) {
        var section = ConditionSection.CLOSING_BET;
        return new ConditionSectionResponse(section.responseKey(), section.slug(), section.title(), section.legacyMode(),
            "/api/conditions/" + section.slug(), asOf == null ? null : KST_TIME.format(asOf), status, signals);
    }

    static boolean isPrecloseStatus(String status) {
        return REPLAY.equals(status) || WAITING.equals(status) || DELAYED.equals(status) || RETAINED.equals(status) || isStoredStatus(status);
    }

    static boolean isStoredStatus(String status) {
        return status != null && STATUSES.contains(status);
    }

    private List<ConditionSignalDto> replay(Snapshot view) {
        Instant cutoff = view.minuteCutoff();
        var assessments = view.assessments();
        boolean legacy = LEGACY_STRATEGY_VERSION.equals(view.strategy());
        boolean relaxedVersion = RELAXED_STRATEGY_VERSION.equals(view.strategy());
        boolean watchVersion = WATCH_STRATEGY_VERSION.equals(view.strategy());
        if (!(legacy || relaxedVersion || watchVersion) || !view.signals().isEmpty()
            || relaxedVersion && (!Integer.valueOf(0).equals(view.strictMatchCount()) || !Integer.valueOf(0).equals(view.relaxedMatchCount()))
            || watchVersion && !Integer.valueOf(0).equals(view.watchMatchCount())
            || !(EMPTY.equals(view.status()) || PARTIAL.equals(view.status()))
            || !inScanWindow(cutoff, view.date()) || !inScanWindow(view.publishedAt(), view.date())
            || !FINAL_SCAN.equals(cutoff.atZone(KST).toLocalTime().truncatedTo(ChronoUnit.MINUTES))
            || assessments == null || assessments.size() > EVIDENCE_LIMIT
            || assessments.stream().anyMatch(row -> row != null && row.judgement() != null
                && row.judgement().setups() != null && row.judgement().eligible())) {
            return List.of();
        }
        var verified = new LinkedHashMap<String, Assessment>();
        for (var row : assessments) {
            if (row == null || row.judgement() == null || row.judgement().setups() == null || row.dayChangePct() == null
                || !Double.isFinite(row.dayChangePct()) || row.rankingSource() == null
                || !RANKING_SOURCES.contains(row.rankingSource())
                || !StockUniverseFilters.isKoreanSpotEquity(row.stockName(), row.stockCode())
                || !recentBeforeAuction(row.rankingFetchedAt(), cutoff, cutoff, view.date())
                || !usable(row.observation(), cutoff, view.publishedAt(), view.date())) continue;
            verified.putIfAbsent(row.stockCode(), row);
        }
        return signals(select(List.copyOf(verified.values()), cutoff).rows(), cutoff, view.publishedAt(), true);
    }

    private static Selection select(List<Assessment> assessments, Instant cutoff) {
        var selected = new LinkedHashMap<String, EvaluatedSignal>();
        for (var row : assessments) if (row.judgement() != null && row.judgement().eligible())
            selected.putIfAbsent(row.stockCode(), new EvaluatedSignal(row, row.judgement()));
        int strict = selected.size();
        Integer relaxed = fill(selected, assessments, cutoff, JonggaPrecloseStrategy.Profile.RELAXED);
        Integer watch = fill(selected, assessments, cutoff, JonggaPrecloseStrategy.Profile.WATCH);
        Integer ranked = fill(selected, assessments, cutoff, JonggaPrecloseStrategy.Profile.RANK);
        return new Selection(List.copyOf(selected.values()), strict, relaxed, watch, ranked);
    }

    private static Integer fill(LinkedHashMap<String, EvaluatedSignal> selected, List<Assessment> assessments,
                                Instant cutoff, JonggaPrecloseStrategy.Profile profile) {
        if (selected.size() >= DISPLAY_LIMIT) return null;
        int before = selected.size();
        for (var candidate : matches(assessments, cutoff, profile)) selected.putIfAbsent(candidate.assessment().stockCode(), candidate);
        return selected.size() - before;
    }

    private static List<EvaluatedSignal> matches(List<Assessment> assessments, Instant cutoff, JonggaPrecloseStrategy.Profile profile) {
        return assessments.stream().filter(row -> row.observation() != null)
            .map(row -> new EvaluatedSignal(row, JonggaPrecloseStrategy.evaluate(row.observation().facts(), row.dayChangePct(), cutoff, profile)))
            .filter(row -> row.judgement().eligible()).toList();
    }

    private List<ConditionSignalDto> signals(List<EvaluatedSignal> eligible, Instant cutoff, Instant publishedAt, boolean replay) {
        var selected = eligible.stream()
            .sorted(Comparator.comparingInt((EvaluatedSignal row) -> row.judgement().score()).reversed()
                .thenComparing(Comparator.comparingDouble((EvaluatedSignal row) ->
                    (double) lastClose(row.assessment(), cutoff) / row.assessment().observation().facts().todayHigh()).reversed())
                .thenComparing(row -> row.assessment().stockCode()))
            .limit(DISPLAY_LIMIT).toList();
        var rows = new ArrayList<ConditionSignalDto>();
        for (var candidate : selected) rows.add(signal(candidate, rows.size() + 1, cutoff, publishedAt, replay));
        return List.copyOf(rows);
    }

    private Snapshot current(LocalDate date) {
        Snapshot snapshot = latest;
        if (snapshot != null && date.equals(snapshot.date())) return snapshot;
        if (date.equals(restoredDate)) return null;
        synchronized (snapshots) {
            if (latest != null && date.equals(latest.date())) return latest;
            if (!date.equals(restoredDate)) {
                latest = snapshots.read(date).orElse(null);
                restoredDate = date;
            }
            return latest;
        }
    }

    private void publish(Snapshot snapshot, ScanRun run, int preferredCount, boolean evidenceLimited, boolean budgetStopped) {
        long elapsedNanos = nanoTime.getAsLong() - run.startedNanos();
        synchronized (snapshots) {
            snapshots.write(snapshot);
            latest = snapshot;
            restoredDate = snapshot.date();
        }
        int missing = 0;
        int unknown = 0;
        int zeroVolumeCandidates = 0;
        for (var row : snapshot.assessments()) {
            if (row.observation() == null) missing++;
            if (row.judgement() == null) continue;
            if (!row.judgement().complete()) unknown++;
            if (row.judgement().checks().stream().anyMatch(check ->
                    "liquidity.1".equals(check.id()) && "FAIL".equals(check.status()))) zeroVolumeCandidates++;
        }
        log.info("[JonggaPreclose] started={} cutoff={} status={} recovery={} checked={} candidates={} preferred={} "
                + "missingObservations={} unknownJudgements={} zeroVolumeCandidates={} elapsedMs={} budgetMs={} budgetStopped={} "
                + "evidenceLimit={} evidenceLimited={} rankings={}",
            KST_TIME.format(run.started()), KST_TIME.format(snapshot.minuteCutoff()), snapshot.status(), run.recovery(),
            snapshot.consideredCount(), snapshot.signals().size(), preferredCount, missing, unknown, zeroVolumeCandidates,
            Duration.ofNanos(elapsedNanos).toMillis(), SCAN_BUDGET.toMillis(), budgetStopped,
            EVIDENCE_LIMIT, evidenceLimited, snapshot.rankingCoverage());
    }

    private ConditionSignalDto signal(EvaluatedSignal matched, int rank, Instant cutoff, Instant publishedAt, boolean replay) {
        var row = matched.assessment();
        var observation = row.observation();
        var judgement = matched.judgement();
        boolean watch = judgement.setups().contains(JonggaPrecloseStrategy.LATE_REBOUND_WATCH);
        boolean rankCandidate = judgement.setups().contains(JonggaPrecloseStrategy.RANKED_REFERENCE);
        boolean referenceOnly = replay || watch || rankCandidate;
        String status = rankCandidate ? RANK_CANDIDATE : watch ? WATCH_CANDIDATE
            : judgement.setups().contains(JonggaPrecloseStrategy.RELAXED_STRENGTH_HOLD) ? "마감 전 완화 후보" : "마감 전 포착";
        String price = String.format(Locale.KOREA, "%,d", lastClose(row, cutoff));
        var checks = judgement.checks().stream().map(check -> evidenceTime(check, row)).toList();
        var setupLabels = judgement.setups().stream().map(id -> switch (id) {
            case "CONFIRMED_20D_BREAKOUT" -> "20거래일 고점 돌파";
            case JonggaPrecloseStrategy.RELAXED_STRENGTH_HOLD -> "완화 기준 · 마감 강세 유지";
            case JonggaPrecloseStrategy.LATE_REBOUND_WATCH -> "관찰 후보 · 고가권에서 막판 반등";
            case JonggaPrecloseStrategy.RANKED_REFERENCE -> "순위 후보 · 검증된 종목의 관찰 기준 충족도와 고가 근접도";
            default -> "마감 전 강세 지속";
        }).toList();
        var evidence = new ArrayList<>(judgement.evidence());
        evidence.addAll(setupLabels);
        if (replay) evidence.addFirst("저장된 최종 스캔의 완료 분봉으로 장 종료 후 재검증");
        return new ConditionSignalDto(ConditionSection.CLOSING_BET.responseKey(), ConditionSection.CLOSING_BET.legacyMode(),
            rank, row.stockName(), row.stockCode(),
            price, referenceOnly ? "-" : price, "-", "-", String.format(Locale.ROOT, "%+.2f%%", row.dayChangePct()), status,
            judgement.score(), 0, judgement.score(), String.join(" · ", setupLabels), List.copyOf(evidence),
            List.of("종가 단일가에서 가격 변동 가능", "익일 시가 갭 가능"), "마감 전 강세 또는 돌파 조건 이탈",
            referenceOnly ? null : KST_TIME.format(publishedAt), checks);
    }

    private static long lastClose(Assessment row, Instant cutoff) {
        Instant lastCompletedStart = cutoff.minusSeconds(60);
        return row.observation().facts().minutes().stream()
            .filter(minute -> minute != null && minute.startedAt() != null && !minute.startedAt().isAfter(lastCompletedStart))
            .max(Comparator.comparing(JonggaPrecloseStrategy.Minute::startedAt)).orElseThrow().close();
    }

    private static ConditionCheck evidenceTime(ConditionCheck check, Assessment row) {
        if ("UNKNOWN".equals(check.status())) return check;
        var observation = row.observation();
        Instant observed = switch (check.id()) {
            case "liquidity.0" -> observation.dailyFetchedAt();
            case "technical.3" -> row.rankingFetchedAt();
            case "technical.0", "technical.2" -> observation.dailyFetchedAt().isAfter(observation.minuteFetchedAt())
                ? observation.dailyFetchedAt() : observation.minuteFetchedAt();
            default -> observation.minuteFetchedAt();
        };
        String source = "technical.3".equals(check.id()) ? switch (row.rankingSource()) {
            case "TURNOVER" -> "KIS 거래대금 순위";
            case "FOREIGN_NET_BUY" -> "KIS 외국인 순매수 순위";
            case "VOLUME" -> "KIS 거래량 순위";
            case "GAINERS" -> "KIS 상승률 순위";
            default -> check.source();
        } : check.source();
        return new ConditionCheck(check.id(), check.category(), check.criterion(), check.status(),
            check.observedValue(), source, observed.toString());
    }

    private boolean usable(JonggaPrecloseKisSource.Observation observation, Instant cutoff, Instant now, LocalDate date) {
        return observation != null && observation.facts() != null
            && recentBeforeAuction(observation.dailyFetchedAt(), cutoff, now, date)
            && recentBeforeAuction(observation.minuteFetchedAt(), cutoff, now, date);
    }

    private boolean recentBeforeAuction(Instant fetchedAt, Instant cutoff, Instant now, LocalDate date) {
        return fetchedAt != null && !fetchedAt.isAfter(now) && !fetchedAt.isBefore(cutoff.minusSeconds(90))
            && inScanWindow(fetchedAt, date);
    }

    private boolean inScanWindow(Instant at, LocalDate date) {
        var local = at.atZone(KST);
        return date.equals(local.toLocalDate()) && regularSession(date)
            && !local.toLocalTime().isBefore(SCAN_START) && local.toLocalTime().isBefore(AUCTION_START);
    }

    private boolean regularSession(LocalDate date) {
        return KoreanMarketCalendar.isTradingDay(date) && !excludedSessions.contains(date);
    }

    private static Double changePct(String value) {
        if (value == null || !value.trim().matches("[+-]?\\d+(?:\\.\\d+)?%?")) return null;
        double result = Double.parseDouble(value.trim().replace("%", ""));
        return Double.isFinite(result) ? result : null;
    }
}
