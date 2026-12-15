package com.bitman.justbuy.service;

import com.bitman.justbuy.dto.condition.ConditionCheck;
import com.bitman.justbuy.dto.condition.ConditionSection;
import com.bitman.justbuy.dto.condition.ConditionSectionResponse;
import com.bitman.justbuy.dto.condition.ConditionSignalDto;
import com.bitman.justbuy.service.KisKeywordScreeningService.PullbackObservation;
import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.bitman.justbuy.util.StockUniverseFilters;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/** One completed-session screen shared by the home page, previews and individual card reads. */
@Service
public class PullbackReboundScanner {
    private static final Logger log = LoggerFactory.getLogger(PullbackReboundScanner.class);
    private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");
    private static final ConditionSection SECTION = ConditionSection.PULLBACK;
    private static final String MODE = KisKeywordScreeningService.PULLBACK_REBOUND;
    private static final int LIMIT = KisKeywordScreeningService.CANDIDATE_LIMIT;
    private static final BigDecimal EOK = BigDecimal.valueOf(100_000_000);

    private final KeywordPullbackCandidateSource source;
    private final KisKeywordScreeningService screening;
    private final KisApiService kis;
    private final StockUniverseService universe;
    private final Clock clock;
    private final ExecutorService worker = Executors.newSingleThreadExecutor(
        Thread.ofPlatform().daemon().name("pullback-daily").factory());
    private boolean running;
    private LocalDate cachedDay;
    private ConditionSectionResponse cached;
    private Instant retryAt;

    private record Match(String code, String name, PullbackObservation data) {}

    @Autowired
    public PullbackReboundScanner(KeywordPullbackCandidateSource source, KisKeywordScreeningService screening,
                                  KisApiService kis, StockUniverseService universe) {
        this(source, screening, kis, universe, Clock.systemUTC());
    }

    PullbackReboundScanner(KeywordPullbackCandidateSource source, KisKeywordScreeningService screening,
                            KisApiService kis, StockUniverseService universe, Clock clock) {
        this.source = source;
        this.screening = screening;
        this.kis = kis;
        this.universe = universe;
        this.clock = clock;
    }

    @PreDestroy
    void stop() { worker.shutdownNow(); }

    @Scheduled(initialDelay = 15_000, fixedDelay = 300_000, scheduler = "marketScanScheduler")
    public void warm() {
        if (kis.isAvailable()) latest();
    }

    // No provider I/O on a request or on Spring's shared scheduler thread.
    public synchronized ConditionSectionResponse latest() {
        Instant now = clock.instant();
        var local = now.atZone(SEOUL);
        LocalDate day = KoreanMarketCalendar.previousTradingDay(local.toLocalDate());
        if (day == null || !kis.isAvailable()) return SECTION.unavailable();
        if (!day.equals(cachedDay)) {
            cachedDay = day;
            cached = null;
            retryAt = null;
        }
        if (!running && (retryAt == null || !now.isBefore(retryAt))) {
            running = true;
            try {
                worker.execute(() -> load(day, now));
            } catch (RejectedExecutionException stopped) {
                running = false;
                return SECTION.unavailable();
            }
        }
        return cached != null ? cached : response(day, "PULLBACK_WAITING", List.of());
    }

    private void load(LocalDate day, Instant now) {
        ConditionSectionResponse result;
        try {
            result = scan(day, now);
        } catch (RuntimeException error) {
            log.warn("[Pullback] source error: {}", error.getClass().getSimpleName());
            result = SECTION.unavailable();
        }
        synchronized (this) {
            running = false;
            if (!day.equals(cachedDay)) return;
            // Never replace verified rows with an empty result caused by a provider failure.
            if (cached == null || cached.signals().isEmpty() || !result.signals().isEmpty()
                || "PULLBACK_EMPTY".equals(result.sourceStatus())) cached = result;
            retryAt = switch (result.sourceStatus()) {
                case "PULLBACK_DAILY", "PULLBACK_EMPTY" -> Instant.MAX;
                // Let the next 5-minute warm-up reuse complete KIS pages before their 10-minute TTL.
                case "PULLBACK_PARTIAL" -> clock.instant().plusSeconds(240);
                default -> clock.instant().plusSeconds(120);
            };
        }
    }

    ConditionSectionResponse scan(LocalDate day, Instant now) {
        var codes = new LinkedHashSet<String>();
        for (String code : source.candidates(day)) {
            if (ordinaryShare(code)) codes.add(code);
            if (codes.size() == LIMIT) break;
        }
        // A ranking alone never qualifies a stock. If the dated screen has no candidates,
        // use KIS rankings only as a secondary pool and disclose its limited coverage.
        boolean fallback = codes.isEmpty();
        if (fallback) {
            for (String code : screening.preferredCodes(Set.of(MODE), now).codes()) {
                if (ordinaryShare(code)) codes.add(code);
                if (codes.size() == LIMIT) break;
            }
        }
        if (codes.isEmpty()) return SECTION.unavailable();
        var measurements = screening.measure(List.copyOf(codes), Set.of(MODE), now);
        List<Match> matches = new ArrayList<>();
        int verified = 0;
        for (String code : codes) {
            var values = measurements.byCode().get(code);
            var reading = values == null ? null : values.get(MODE);
            if (reading == null || !day.equals(reading.asOf())) continue;
            if (BigDecimal.ZERO.compareTo(reading.value()) == 0) {
                verified++;
                continue;
            }
            PullbackObservation data = reading.pullback();
            if (!day.equals(reading.eventDate()) || BigDecimal.ONE.compareTo(reading.value()) != 0
                || data == null || data.turnover() == null || data.average20() == null) continue;
            var identity = universe.find(code);
            if (identity.isPresent() && identity.get().excluded()) {
                verified++;
                continue;
            }
            String name = identity.map(StockUniverseService.Stock::name).orElse(data.name());
            if (!StockUniverseFilters.isKoreanSpotEquity(name, code)) continue;
            verified++;
            if (ConditionLiquidityPolicy.evaluate(MODE, data.turnover(), data.average20(), null).eligible()) {
                matches.add(new Match(code, name, data));
            }
        }
        matches.sort(Comparator.comparing((Match match) -> match.data().turnover()).reversed()
            .thenComparing(Match::code));
        var signals = new ArrayList<ConditionSignalDto>();
        for (Match match : matches.stream().limit(3).toList()) {
            signals.add(signal(day, match, signals.size() + 1));
        }
        boolean incomplete = fallback || measurements.truncated() || verified < codes.size();
        String status = verified == 0 ? "DATA_UNAVAILABLE" : incomplete ? "PULLBACK_PARTIAL"
            : signals.isEmpty() ? "PULLBACK_EMPTY" : "PULLBACK_DAILY";
        log.info("[Pullback] session={} status={} pool={} checked={} published={} rankingFallback={} examined={} measured={}",
            day, status, codes.size(), verified, signals.size(), fallback, measurements.examinedCount(), measurements.byCode().size());
        return response(day, status, signals);
    }

    private static boolean ordinaryShare(String code) {
        return code != null && code.matches("[0-9]{5}0");
    }

    private static ConditionSectionResponse response(LocalDate day, String status, List<ConditionSignalDto> signals) {
        return new ConditionSectionResponse(SECTION.responseKey(), SECTION.slug(), SECTION.title(), MODE,
            "/api/conditions/" + SECTION.slug(), day.toString(), status, List.copyOf(signals));
    }

    private static String won(BigDecimal price) {
        return String.format(Locale.KOREA, "%,d원", price.longValueExact());
    }

    private static String eok(BigDecimal value) {
        return value.divide(EOK, 2, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString() + "억 원";
    }

    private static ConditionCheck technical(int index, String rule, String value, LocalDate day) {
        return new ConditionCheck("technical." + index, "technical", rule, "PASS", value,
            KisKeywordScreeningService.SOURCE, day.toString());
    }

    private static ConditionSignalDto signal(LocalDate day, Match match, int rank) {
        var data = match.data();
        String average = eok(data.average20());
        var checks = List.of(
            technical(0, "급등일 종가 " + won(data.surgeClose()) + " · 전일 대비 8% 이상", data.surgeRate(), data.surgeDay()),
            technical(1, "조정일 종가 " + won(data.dipClose()) + " · 급등 종가 대비 3~10% 하락", data.dipRate(), data.dipDay()),
            technical(2, "반등일 종가 " + won(data.reboundClose()) + " · 전일 대비 1% 이상", data.reboundRate(), day),
            technical(3, "반등일 양봉 · 종가 > 시가",
                "시가 " + won(data.reboundOpen()) + " → 종가 " + won(data.reboundClose()), day),
            new ConditionCheck("liquidity.0", "liquidity", "직전 20거래일 평균 거래대금 50억 원 이상", "PASS",
                "평균 " + average + " · 반등일 " + eok(data.turnover()),
                ConditionLiquidityService.LIQUIDITY_CHECK_SOURCE, day.toString()));
        return new ConditionSignalDto(SECTION.responseKey(), MODE, rank, match.name(), match.code(),
            won(data.reboundClose()), "-", "-", "-", "-", "반등 양봉 확인", 0, 0, 0,
            "급등 " + data.surgeRate() + " → 눌림 " + data.dipRate() + " → 양봉 반등 " + data.reboundRate(),
            List.of("KIS 수정 일봉 22개 확인", "확인한 후보 중 반등일 거래대금 순"),
            List.of("기준일 이후 가격과 거래량은 달라질 수 있습니다."),
            "새 거래일의 일봉이 확정되면 급등·조정·양봉 반등 조건을 다시 판정합니다.", day.toString(), checks);
    }
}
