package com.bitman.justbuy.dto.condition;

import java.util.List;

public record ConditionSignalDto(
    String section,
    String mode,
    int rank,
    String stockName,
    String stockCode,
    String capturePrice,
    String currentPrice,
    String highPrice,
    String stopLoss,
    String maxReturnPct,
    String status,
    int ruleScore,
    int aiScore,
    int finalScore,
    String summary,
    List<String> evidence,
    List<String> riskFlags,
    String invalidation,
    String capturedAt,
    List<ConditionCheck> conditionChecks
) {
    public ConditionSignalDto {
        conditionChecks = conditionChecks == null ? ConditionCheck.unknown(mode) : List.copyOf(conditionChecks);
    }

    // Existing producers and stored snapshots remain compatible; missing evidence is never a pass.
    public ConditionSignalDto(String section, String mode, int rank, String stockName, String stockCode,
        String capturePrice, String currentPrice, String highPrice, String stopLoss, String maxReturnPct,
        String status, int ruleScore, int aiScore, int finalScore, String summary, List<String> evidence,
        List<String> riskFlags, String invalidation, String capturedAt) {
        this(section, mode, rank, stockName, stockCode, capturePrice, currentPrice, highPrice, stopLoss,
            maxReturnPct, status, ruleScore, aiScore, finalScore, summary, evidence, riskFlags, invalidation,
            capturedAt, null);
    }

    /** A verified row does not imply that the entire candidate pool was observable. */
    public ConditionSignalDto withLimitedCoverage() {
        var flags = new java.util.ArrayList<String>();
        flags.add("일부 후보의 시세나 수급을 확인하지 못해 검증된 종목만 표시합니다.");
        if (riskFlags != null) flags.addAll(riskFlags);
        return new ConditionSignalDto(section, mode, rank, stockName, stockCode, capturePrice, currentPrice,
            highPrice, stopLoss, maxReturnPct, status, ruleScore, aiScore, finalScore, summary, evidence,
            List.copyOf(flags), invalidation, capturedAt, conditionChecks);
    }

    public ConditionSignalDto withChecks(List<ConditionCheck> checks) {
        return new ConditionSignalDto(section, mode, rank, stockName, stockCode, capturePrice, currentPrice,
            highPrice, stopLoss, maxReturnPct, status, ruleScore, aiScore, finalScore, summary, evidence,
            riskFlags, invalidation, capturedAt, checks);
    }
}
