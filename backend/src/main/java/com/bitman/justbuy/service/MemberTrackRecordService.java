package com.bitman.justbuy.service;

import com.bitman.justbuy.dto.performance.MemberTrackRecordResponse;
import com.bitman.justbuy.dto.performance.MemberTrackRecordResponse.ModeRecord;
import com.bitman.justbuy.entity.AnalysisTrackRecord;
import com.bitman.justbuy.repository.TrackRecordRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 회원용 모드별 트랙레코드 집계.
 *
 * <p>이미 쌓여 있는 {@link AnalysisTrackRecord} 를 모드·기간으로 묶어 승률·평균수익·
 * 시장 대비 초과수익을 낸다. 새로 수집하는 데이터는 없다 — 화면이 없었을 뿐이다.
 *
 * <p>단타 당일 종가와 종가매매 익일 종가는 각 모드의 {@code closeReturn}으로 측정한다.
 * 스윙·주도주·테마주는 일봉 갱신 잡에서 계산한 {@code return1d}를 쓴다.
 */
@Service
@Transactional(readOnly = true)
public class MemberTrackRecordService {

    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final int DEFAULT_DAYS = 30;
    private static final int MAX_DAYS = 365;

    /**
     * 모드별 성과 기준. <b>모드마다 수익률의 의미가 다르다</b> — 하나로 뭉뚱그리면 거짓말이 된다.
     *
     * <p>단타는 장중 포착가 대비 <b>같은 날</b> 종가({@code verifyTodayShortTermClose} 가 당일을 검증),
     * 종가매매는 추천일 종가 대비 <b>다음 세션</b> 종가, 나머지 프리컴퓨트 모드는 가격 갱신 잡이
     * 1거래일 이후 해당 날짜의 종가로 채우는 값이다.
     *
     * <p>{@code benchmarkComparable} 은 시장 대비 초과수익을 계산해도 되는지다. 벤치마크는
     * "추천일 종가 → 다음 세션 종가" 창이라, 장중 진입(단타)이나 창이 불분명한 모드에 빼면
     * 겹치지도 않는 구간을 뺀 숫자가 나온다. 그런 모드는 초과수익을 내지 않는다.
     */
    private record ModeSpec(String mode, String title, String returnBasis,
                            String hitRateBasis, boolean benchmarkComparable) {}

    private static final List<ModeSpec> MODE_SPECS = List.of(
        new ModeSpec("BREAKOUT", "단타", "장중 포착가 → 당일 종가", "추적 기간 중 도달", false),
        new ModeSpec("REVERSAL_EDGE", "스윙", "추천가 → 1거래일 후 종가", "추적 기간(최대 5거래일) 중 도달", false),
        new ModeSpec("FLOW_LEADER", "주도주", "추천가 → 1거래일 후 종가", "추적 기간(최대 5거래일) 중 도달", false),
        new ModeSpec("CATALYST_BURST", "테마주", "추천가 → 1거래일 후 종가", "추적 기간(최대 5거래일) 중 도달", false),
        new ModeSpec("JONGGA_V2", "종가매매", "추천일 종가 → 익일 종가", "익일 고가/저가 기준", true)
    );

    /** 국내 일일 가격제한폭(±30%) + 반올림 여유. 초과 = corporate action 오염. */
    private static final double DAILY_PRICE_LIMIT_PCT = 30.5;

    private final TrackRecordRepository repository;
    private final MarketBenchmarkService benchmarkService;

    public MemberTrackRecordService(TrackRecordRepository repository,
                                    MarketBenchmarkService benchmarkService) {
        this.repository = repository;
        this.benchmarkService = benchmarkService;
    }

    public MemberTrackRecordResponse getTrackRecord(Integer daysParam) {
        int days = daysParam == null ? DEFAULT_DAYS : Math.max(1, Math.min(daysParam, MAX_DAYS));
        LocalDate to = LocalDate.now(KST);
        // Spring Data Between은 양 끝을 모두 포함한다.
        LocalDate from = to.minusDays(days - 1L);

        List<ModeRecord> modes = new ArrayList<>();
        List<Sample> all = new ArrayList<>();
        int totalSignals = 0;
        int comparable = 0;

        for (ModeSpec spec : MODE_SPECS) {
            List<AnalysisTrackRecord> records = repository
                .findByModeAndAnalysisDateBetweenOrderByAnalysisDateDescCreatedAtDesc(spec.mode(), from, to);
            totalSignals += records.size();
            List<Sample> samples = samplesFor(spec, records, from, to);
            if (spec.benchmarkComparable()) comparable += samples.size();
            all.addAll(samples);
            modes.add(aggregate(spec, records.size(), samples));
        }

        // 전체는 기준이 다른 모드를 합친 값이라 단일 지표로 읽히면 안 된다. 라벨로 명시한다.
        ModeRecord overall = aggregate(
            new ModeSpec("ALL", "전체", "모드별 기준 혼합", "모드별 기준 혼합", false), totalSignals, all);
        long compared = all.stream().filter(sample -> sample.excess() != null).count();
        String benchmarkLabel = compared == 0 ? null
            : "종가매매 검증 " + comparable + "건 중 " + compared + "건을 KOSPI200 ETF와 비교했습니다.";

        return new MemberTrackRecordResponse(
            from.toString(), to.toString(), days, modes, overall, benchmarkLabel, note(overall, comparable > 0 && compared == 0));
    }

    private static String note(ModeRecord overall, boolean benchmarkMissing) {
        if (overall.totalSignals() == 0) {
            return "해당 기간에 기록된 포착이 없습니다.";
        }
        if (overall.verifiedCount() == 0) {
            return "포착 기록은 있지만 아직 해당 기간의 성과를 확인할 수 없습니다. 미검증 기록은 승률과 평균에서 제외합니다.";
        }
        // 모드마다 수익률 기준이 다르므로 한 문장으로 뭉뚱그리지 않는다.
        String base = "승률은 검증된 포착 중 수익률이 양수인 비율입니다. 보합도 분모에 포함합니다."
            + " 시장 비교는 같은 기간의 자료가 있는 종가매매에만 표시합니다."
            + " 과거 측정 기준이 바뀌기 전 기록에는 당시 계산값이 포함됩니다.";
        return benchmarkMissing ? base + " 현재 비교 가능한 시장 자료가 없습니다." : base;
    }

    /** 집계에 쓸 수 있게 정제된 레코드 1건. */
    private record Sample(double ret, Double excess, boolean hitTarget, boolean hitStop,
                          boolean hasTarget, boolean hasStop, Double maxReturn) {}

    private List<Sample> samplesFor(ModeSpec spec, List<AnalysisTrackRecord> records,
                                    LocalDate from, LocalDate to) {
        List<Sample> samples = new ArrayList<>();
        // 비교 가능한 수익률이 있을 때만 해당 기간의 일봉을 한 번 조회한다.
        Map<LocalDate, KisApiService.DailyOhlc> benchmark = null;
        for (AnalysisTrackRecord record : records) {
            Double ret = primaryReturn(spec, record);
            if (ret == null || !Double.isFinite(ret) || Math.abs(ret) > DAILY_PRICE_LIMIT_PCT) continue;

            Double excess = null;
            // 창이 맞는 모드에서만 초과수익을 낸다.
            if (spec.benchmarkComparable() && benchmarkService != null && record.getAnalysisDate() != null) {
                if (benchmark == null) benchmark = benchmarkService.series(MarketBenchmarkService.KOSPI_PROXY, from, to);
                Double market = MarketBenchmarkService
                    .nextSessionReturnPct(benchmark, record.getAnalysisDate()).orElse(null);
                if (market != null) excess = round2(ret - market);
            }
            Double maxRet = record.getMaxReturn1d();
            if (maxRet != null && (!Double.isFinite(maxRet) || Math.abs(maxRet) > DAILY_PRICE_LIMIT_PCT)) maxRet = null;

            samples.add(new Sample(ret, excess, record.isHitTarget(), record.isHitStop(),
                validTarget(record), validStop(record), maxRet));
        }
        return samples;
    }

    private static boolean validTarget(AnalysisTrackRecord record) {
        Long entry = record.getPriceAtAnalysis();
        Long target = record.getTargetPrice();
        return entry != null && entry > 0 && target != null && target > entry;
    }

    private static boolean validStop(AnalysisTrackRecord record) {
        Long entry = record.getPriceAtAnalysis();
        Long stop = record.getStopLoss();
        return entry != null && entry > 0 && stop != null && stop > 0 && stop < entry;
    }

    // 일반 가격 갱신 잡은 단타에도 다음 거래일 수익률을 채운다. 당일 종가가 없을 때 이를 대신 쓰면 안 된다.
    private static Double primaryReturn(ModeSpec spec, AnalysisTrackRecord record) {
        return switch (spec.mode()) {
            case "BREAKOUT", "JONGGA_V2" -> record.getCloseReturn();
            default -> record.getReturn1d();
        };
    }

    private ModeRecord aggregate(ModeSpec spec, int totalSignals, List<Sample> samples) {
        if (samples.isEmpty()) {
            return new ModeRecord(spec.mode(), spec.title(), spec.returnBasis(), spec.hitRateBasis(),
                totalSignals, 0, 0, 0, "-", "-", "-", "-", "-", "-", "-", "-");
        }

        int wins = 0, losses = 0, targetHits = 0, stopHits = 0, beats = 0;
        int targetSet = 0, stopSet = 0;
        double retSum = 0, maxSum = 0, benchSum = 0, excessSum = 0;
        int maxCount = 0, excessCount = 0;

        for (Sample s : samples) {
            retSum += s.ret();
            if (s.ret() > 0) wins++; else if (s.ret() < 0) losses++;
            // 목표가/손절가가 애초에 설정된 건에 대해서만 도달률을 센다.
            // 값이 없는 모드까지 분모에 넣으면 "손절 0%" 같은 착시가 생긴다.
            if (s.hasTarget()) { targetSet++; if (s.hitTarget()) targetHits++; }
            if (s.hasStop())   { stopSet++;  if (s.hitStop())   stopHits++; }
            if (s.maxReturn() != null) { maxSum += s.maxReturn(); maxCount++; }
            if (s.excess() != null) {
                excessSum += s.excess();
                benchSum += s.ret() - s.excess();
                excessCount++;
                if (s.excess() > 0) beats++;
            }
        }

        int n = samples.size();
        return new ModeRecord(
            spec.mode(), spec.title(), spec.returnBasis(), spec.hitRateBasis(),
            totalSignals,
            n,
            wins,
            losses,
            pct(wins, n),
            signed(retSum / n),
            maxCount > 0 ? signed(maxSum / maxCount) : "-",
            pct(targetHits, targetSet),
            pct(stopHits, stopSet),
            excessCount > 0 ? signed(benchSum / excessCount) : "-",
            excessCount > 0 ? signed(excessSum / excessCount) : "-",
            excessCount > 0 ? pct(beats, excessCount) : "-"
        );
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    private static String signed(double v) {
        // -0.005 ~ 0 구간이 "-0.00%" 로 찍혀 손실색으로 렌더되는 것을 막는다.
        double normalized = Math.abs(v) < 0.005 ? 0.0 : v;
        return String.format(Locale.KOREA, "%+.2f%%", normalized);
    }

    private static String pct(int numerator, int denominator) {
        if (denominator <= 0) return "-";
        return Math.round((double) numerator / denominator * 100) + "%";
    }
}
