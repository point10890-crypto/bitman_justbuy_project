package com.bitman.justbuy.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;
import static org.mockito.Mockito.mock;

class FormulaLiveProcessTest {
    @Test
    void runsBothPackagedScriptsThroughTheWindowsPythonProcess(@TempDir Path temp) throws Exception {
        var python = Path.of("C:/Kiwoom수식_Agent/kis-mcp/.venv/Scripts/python.exe");
        assumeTrue(Files.isRegularFile(python), "Formula Python runtime required");
        var root = Files.createDirectory(temp.resolve("수식 감시"));
        var backtest = Files.createDirectory(root.resolve("backtest"));
        Files.createFile(backtest.resolve("__init__.py"));
        Files.writeString(backtest.resolve("manifest.json"), "[]");
        Files.writeString(backtest.resolve("eight_selector.py"), """
            from pathlib import Path
            from types import SimpleNamespace
            import numpy as np
            qr = SimpleNamespace(OUT=Path(__file__).parent, CUTOFF='20250101')
            def _index(rows): return {}
            def _calendar(archives): return []
            def evaluate_eight(bars, day):
                assert bars[-1]['date'] == day
                return dict(status='filtered_out', detected=False)
            """);

        var day = LocalDate.of(2026, 12, 22);
        var bars = new ArrayList<Map<String, ?>>();
        for (int i = 0; i <= 250; i++) {
            int close = i == 250 ? 10_300 : 10_000 - i;
            bars.add(Map.of("date", day.minusDays(250 - i).format(DateTimeFormatter.BASIC_ISO_DATE),
                "open", close - 10, "high", close + 10, "low", close - 20, "close", close, "volume", 1000));
        }
        var timestamp = "2026-12-22T00:05:00Z";
        var row = Map.of("code", "000001", "name", "테스트 종목", "observed_at", timestamp, "bars", bars);
        var monitor = new FormulaLiveMonitor(mock(KisApiService.class), new ObjectMapper(),
            root.toString(), python.toString(), "unused.json", false);
        try {
            var result = monitor.evaluate(Map.of("day", "20261222", "through", "20261221",
                "finished", timestamp, "environment", "paper", "rows", List.of(row)));
            assertThat(result.path("input_count").asInt()).isEqualTo(1);
            assertThat(result.path("environment").asText()).isEqualTo("paper");
            assertThat(result.path("counts").path("original").asInt(-1)).isZero();
            assertThat(result.at("/riemann/candidates/0/name").asText()).isEqualTo("테스트 종목");
            assertThat(monitor.evaluate(Map.of("recheck", List.of(row))).at("/000001/passed").asBoolean()).isTrue();
            bars.set(250, Map.of("date", "20261222", "open", 10_290, "high", 10_310, "low", 9_700,
                "close", 9_710, "volume", 1200));
            assertThat(monitor.evaluate(Map.of("recheck", List.of(row))).at("/000001/passed").booleanValue()).isFalse();
        } finally {
            monitor.stop();
        }
    }
}
