package com.bitman.justbuy.service;

import com.bitman.justbuy.dto.condition.ConditionCheck;
import com.bitman.justbuy.service.JonggaPrecloseStrategy.Facts;
import com.bitman.justbuy.service.JonggaPrecloseStrategy.Minute;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.IntStream;

import static org.assertj.core.api.Assertions.assertThat;

class JonggaPrecloseStrategyTest {
    private static final Instant DECISION = Instant.parse("2026-11-27T06:20:00Z");

    @Test void explicitZeroVolumeDisqualifiesAllProfilesButGapsAndInvalidBarsStayUnknown() {
        var sample = new ArrayList<>(bars(40, 120));
        Minute m = sample.get(10);
        sample.set(10, new Minute(m.startedAt(), m.close(), 0));
        for (var profile : JonggaPrecloseStrategy.Profile.values()) {
            var result = JonggaPrecloseStrategy.evaluate(facts(sample, 10_030L), 8, DECISION, profile);
            assertThat(result.complete()).isTrue();
            assertThat(result.eligible()).isFalse();
            assertThat(result.checks()).anyMatch(c -> c.id().equals("liquidity.1") && c.status().equals("FAIL"));
        }
        sample.add(m);
        assertThat(JonggaPrecloseStrategy.evaluate(facts(sample, 10_030L), 8, DECISION).complete()).isFalse();
        sample.removeLast();
        sample.removeFirst();
        assertThat(JonggaPrecloseStrategy.evaluate(facts(sample, 10_030L), 8, DECISION).complete()).isFalse();
        sample = new ArrayList<>(bars(40, 120));
        sample.set(10, new Minute(m.startedAt(), m.close(), -1));
        assertThat(JonggaPrecloseStrategy.evaluate(facts(sample, 10_030L), 8, DECISION).complete()).isFalse();
    }

    @Test void bothVerifiedSetupsUseCompletedVolumeWithoutRewardingLargerDailyGain() {
        var facts = facts(bars(40, 120), 10_030L);
        var lower = JonggaPrecloseStrategy.evaluate(facts, 3, DECISION);
        var upper = JonggaPrecloseStrategy.evaluate(facts, 12, DECISION);

        assertThat(lower.eligible()).isTrue();
        assertThat(lower.complete()).isTrue();
        assertThat(lower.setups()).containsExactly("STRENGTH_CONTINUATION", "CONFIRMED_20D_BREAKOUT");
        assertThat(lower.score()).isBetween(1, 99).isEqualTo(upper.score());
        assertThat(lower.evidence()).anyMatch(line -> line.contains("종가×거래량 가중평균"));
        assertThat(JonggaPrecloseStrategy.evaluate(facts, 12.001, DECISION).eligible()).isFalse();
    }

    @Test void aMildRiseMayQualifyOnlyViaTheConfirmedBreakout() {
        var verdict = JonggaPrecloseStrategy.evaluate(facts(bars(10, 120), 10_005L), 8, DECISION);
        assertThat(verdict.setups()).containsExactly("CONFIRMED_20D_BREAKOUT");
        assertThat(JonggaPrecloseStrategy.evaluate(facts(bars(10, 119), 10_005L), 8, DECISION).eligible()).isFalse();
    }

    @Test void usesNeitherOpenMinuteNorLaterRowsAndRequiresTheMostRecentWindow() {
        var valid = bars(40, 120);
        var sample = new ArrayList<>(valid);
        sample.add(new Minute(DECISION, 50_000, 1_000_000));
        sample.add(new Minute(DECISION.plusSeconds(60), 80_000, 1_000_000));
        assertThat(JonggaPrecloseStrategy.evaluate(facts(sample, 10_030L), 8, DECISION.plusSeconds(10)))
            .isEqualTo(JonggaPrecloseStrategy.evaluate(facts(valid, 10_030L), 8, DECISION.plusSeconds(10)));

        sample.remove(19);
        var missing = JonggaPrecloseStrategy.evaluate(facts(sample, 10_030L), 8, DECISION);
        assertThat(missing.eligible()).isFalse();
        assertThat(missing.complete()).isFalse();
        assertThat(missing.checks()).anyMatch(check -> check.status().equals("UNKNOWN"));
    }

    @Test void duplicateAndStaleMinuteCannotReplaceAMissingObservation() {
        var sample = new ArrayList<>(bars(40, 120));
        sample.add(sample.get(0));
        var duplicate = JonggaPrecloseStrategy.evaluate(facts(sample, 10_030L), 8, DECISION);
        assertThat(duplicate.setups()).isEmpty();
        assertThat(duplicate.complete()).isFalse();

        var stale = bars(40, 120).stream()
            .map(bar -> new Minute(bar.startedAt().minusSeconds(60), bar.close(), bar.volume())).toList();
        assertThat(JonggaPrecloseStrategy.evaluate(facts(stale, 10_030L), 8, DECISION).complete()).isFalse();
    }

    @Test void measuredDecemberCandidatePassesOnlyRelaxedMomentum() {
        Instant cutoff = Instant.parse("2026-12-01T06:16:00Z");
        var facts = new Facts(16030, 17460, 46_274_180_120L, 17600L, khVatecMinutes(cutoff));
        assertThat(JonggaPrecloseStrategy.evaluate(facts, 5.28, cutoff).eligible()).isFalse();

        var relaxed = JonggaPrecloseStrategy.evaluateRelaxed(facts, 5.28, cutoff);

        assertThat(relaxed.setups()).containsExactly("RELAXED_STRENGTH_HOLD");
        assertThat(relaxed.complete()).isTrue();
        assertThat(relaxed.checks()).allMatch(check -> "PASS".equals(check.status()));
        assertThat(relaxed.checks()).filteredOn(check -> check.id().equals("technical.1")).singleElement().satisfies(check -> {
            assertThat(check.criterion()).contains("-0.5%", "거래량");
            assertThat(check.observedValue()).contains("-0.46%", "1.35배");
        });
    }

    @Test void savedDecemberSecondCandidateQualifiesForWatchOnMeasuredLateRebound() {
        Instant cutoff = Instant.parse("2026-12-02T06:16:00Z");
        var facts = samsungElectroFacts(cutoff);
        assertThat(JonggaPrecloseStrategy.evaluate(facts, 5.31, cutoff).eligible()).isFalse();
        assertThat(JonggaPrecloseStrategy.evaluateRelaxed(facts, 5.31, cutoff).eligible()).isFalse();

        var result = JonggaPrecloseStrategy.evaluateWatch(facts, 5.31, cutoff);

        assertThat(result.setups()).containsExactly("LATE_REBOUND_WATCH");
        assertThat(result.checks()).allMatch(check -> "PASS".equals(check.status()));
        assertThat(result.checks()).anyMatch(check -> "technical.5".equals(check.id()) && check.observedValue().equals("+0.20%"));
        assertThat(JonggaPrecloseStrategy.evaluateWatch(new Facts(980000, 1035500, 923_951_844_000L, null,
            facts.minutes().subList(0, 19)), 5.31, cutoff).eligible()).isFalse();
        assertThat(JonggaPrecloseStrategy.evaluateWatch(new Facts(995000, 1035500, 923_951_844_000L, null,
            facts.minutes()), 5.31, cutoff).eligible()).isFalse();
    }

    @Test void relaxedMomentumStillRequiresActualBarsLiquidityAndVolume() {
        Instant cutoff = Instant.parse("2026-12-01T06:16:00Z");
        List<Minute> bars = khVatecMinutes(cutoff);
        assertThat(JonggaPrecloseStrategy.evaluateRelaxed(new Facts(16030, 17460, 100L, null, bars), 5.28, cutoff).eligible()).isFalse();
        assertThat(JonggaPrecloseStrategy.evaluateRelaxed(new Facts(16030, 17460, 46_274_180_120L, null,
            bars.subList(0, 19)), 5.28, cutoff).eligible()).isFalse();
        var lowerVolume = IntStream.range(0, 20).mapToObj(i ->
            new Minute(bars.get(i).startedAt(), bars.get(i).close(), i < 15 ? 100 : 99)).toList();
        assertThat(JonggaPrecloseStrategy.evaluateRelaxed(new Facts(16030, 17460, 46_274_180_120L, null,
            lowerVolume), 5.28, cutoff).eligible()).isFalse();
        assertThat(JonggaPrecloseStrategy.evaluateRelaxed(new Facts(16030, 17460, 46_274_180_120L, null, bars), 2.99, cutoff).eligible()).isFalse();
    }

    @Test void unknownPriorHighNeverQualifiesBreakoutButDoesNotEraseMeasuredStrength() {
        var result = JonggaPrecloseStrategy.evaluate(facts(bars(40, 100), null), 8, DECISION);
        assertThat(result.setups()).containsExactly("STRENGTH_CONTINUATION");
        assertThat(result.complete()).isFalse();
        assertThat(result.checks()).filteredOn(check -> check.id().equals("technical.2"))
            .extracting(ConditionCheck::status).containsExactly("UNKNOWN");
    }

    @Test void hardGatesRejectLowTurnoverAndAvoidPromotingMissingMarketFacts() {
        var good = bars(40, 120);
        var lowTurnover = new Facts(9_950, 10_070, 9_999_999_999L, 10_030L, good);
        var unknown = new Facts(9_950, 0, 10_000_000_000L, 10_030L, good);
        var wideHigh = new Facts(9_950, 10_500, 10_000_000_000L, 10_030L, good);

        assertThat(JonggaPrecloseStrategy.evaluate(lowTurnover, 8, DECISION).eligible()).isFalse();
        assertThat(JonggaPrecloseStrategy.evaluate(wideHigh, 8, DECISION).eligible()).isFalse();
        assertThat(JonggaPrecloseStrategy.evaluate(unknown, 8, DECISION).complete()).isFalse();
        assertThat(JonggaPrecloseStrategy.evaluate(facts(good, 10_030L), Double.NaN, DECISION).eligible()).isFalse();
    }

    @Test void inconsistentDayHighOrNonTradingWindowIsUnknown() {
        var sample = new ArrayList<>(bars(40, 120));
        sample.set(5, new Minute(sample.get(5).startedAt(), 10_071, 100));
        var result = JonggaPrecloseStrategy.evaluate(facts(sample, 10_030L), 8, DECISION);
        assertThat(result.eligible()).isFalse();
        assertThat(result.checks()).filteredOn(check -> check.id().equals("technical.0"))
            .extracting(ConditionCheck::status).containsExactly("UNKNOWN");
        assertThat(JonggaPrecloseStrategy.evaluate(facts(bars(40, 120), 10_030L), 8, DECISION.plusSeconds(600))
            .checks()).allMatch(check -> check.status().equals("UNKNOWN"));
    }

    private static Facts facts(List<Minute> bars, Long prior20High) {
        return new Facts(9_950, 10_070, 10_000_000_000L, prior20High, bars);
    }

    static List<Minute> khVatecMinutes(Instant cutoff) {
        // KIS KRX completed bars 14:56–15:15 in the 2026-12-01 production snapshot.
        long[] closes = {17220, 17210, 17190, 17190, 17170, 17160, 17140, 17120, 17130, 17100,
            17030, 17080, 17070, 17080, 17080, 17075, 17100, 17090, 17130, 17140};
        long[] volumes = {772, 3351, 569, 1308, 3434, 1985, 5411, 2733, 1728, 8065,
            20673, 6378, 1365, 3115, 2903, 1301, 10950, 8151, 5277, 2987};
        return IntStream.range(0, closes.length).mapToObj(i ->
            new Minute(cutoff.minusSeconds((20L - i) * 60), closes[i], volumes[i])).toList();
    }

    static Facts samsungElectroFacts(Instant cutoff) {
        // KIS completed bars 14:56–15:15 from the 2026-12-02 production snapshot.
        long[] closes = {991000,991000,990000,991000,989000,989000,988000,989000,989000,990000,
            988000,987500,987000,988000,987000,988000,988000,992000,990000,990000};
        long[] volumes = {1123,793,980,4331,2251,759,1398,4318,1557,3219,1913,1277,4967,4404,1218,
            2147,1338,3714,1788,1424};
        var bars = IntStream.range(0, closes.length).mapToObj(i ->
            new Minute(cutoff.minusSeconds((20L - i) * 60), closes[i], volumes[i])).toList();
        return new Facts(980000, 1035500, 923_951_844_000L, 1164000L, bars);
    }

    private static List<Minute> bars(int rise, long finalVolume) {
        return IntStream.range(0, 20)
            .mapToObj(i -> new Minute(DECISION.minusSeconds((20L - i) * 60),
                10_000 + rise * i / 19, i < 15 ? 100 : finalVolume)).toList();
    }
}
