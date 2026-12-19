package com.bitman.justbuy.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.support.CronExpression;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;
import static org.mockito.Mockito.*;

class FormulaLiveMonitorTest {
    private static final ZonedDateTime OPEN = ZonedDateTime.parse("2026-12-21T09:05:00+09:00[Asia/Seoul]");
    private final ObjectMapper mapper = new ObjectMapper().findAndRegisterModules();

    @Test
    void warmsHistoryOnlyOnTradingDaysAndStartsAtFivePastNine() throws Exception {
        var schedule = FormulaLiveMonitor.class.getDeclaredMethod("scheduledScan").getAnnotation(Scheduled.class);
        var cron = CronExpression.parse(schedule.cron());
        assertThat(schedule.zone()).isEqualTo("Asia/Seoul");
        assertThat(cron.next(OPEN.minusMinutes(1))).isEqualTo(OPEN);
        assertThat(cron.next(OPEN)).isEqualTo(OPEN.plusMinutes(2));
        assertThat(FormulaLiveMonitor.warming(OPEN.minusMinutes(30))).isTrue();
        assertThat(FormulaLiveMonitor.warming(OPEN.minusDays(1).minusMinutes(30))).isFalse();
        assertThat(FormulaLiveMonitor.warming(OPEN)).isFalse();
        assertThat(FormulaLiveMonitor.inSession(OPEN.minusSeconds(1))).isFalse();
        assertThat(FormulaLiveMonitor.inSession(OPEN)).isTrue();
        assertThat(FormulaLiveMonitor.inSession(OPEN.plusDays(4))).isFalse();
    }

    private void createInputs(Path root) throws java.io.IOException {
        var universe = mapper.createObjectNode().put("market", "UN");
        var active = universe.putArray("active");
        for (int i = 1; i <= 421; i++) active.addObject().put("code", "%06d".formatted(i)).put("name", "test" + i);
        mapper.writeValue(root.resolve("universe.json").toFile(), universe);
        Files.createFile(root.resolve("test-python"));
    }

    @Test
    void warmsAllCodesWithoutPublishingThenRechecksMovingQuoteAndDropsMissingData(@TempDir Path root) throws Exception {
        createInputs(root);
        var kis = mock(KisApiService.class);
        when(kis.isAvailable()).thenReturn(true);
        var chartReads = new AtomicInteger();
        var flakyChart = new AtomicInteger();
        var flakyTrade = new AtomicInteger();
        var pages = new HashMap<String, JsonNode>();
        var monitor = new FormulaLiveMonitor(kis, mapper, root.toString(), "test-python", "universe.json", true) {
            ZonedDateTime time = OPEN.minusMinutes(30);
            @Override ZonedDateTime now() { return time; }
            @Override JsonNode evaluate(Map<String, ?> payload) throws java.io.IOException {
                if (payload.containsKey("recheck")) {
                    var bars = mapper.valueToTree(payload.get("recheck")).at("/0/bars");
                    assertThat(bars.get(bars.size() - 1).path("close").asInt()).isEqualTo(10200);
                    return mapper.readTree("""
                        {"000001":{"passed":true,"conditions":{"B":true}}}
                        """);
                }
                assertThat(payload.get("environment")).isEqualTo("real");
                assertThat(payload.get("through")).isEqualTo("20261218");
                var n = ((Collection<?>) payload.get("rows")).size();
                ObjectNode result = mapper.createObjectNode().put("input_count", n).put("archive_missing", 0);
                result.putObject("riemann").put("checked", n).putArray("candidates").addObject().put("code", "000001");
                return result;
            }
        };
        var history = mock(FormulaHistoryService.class);
        monitor.setHistory(history);
        when(kis.fetchVerifiedReadOnly(anyString(), anyString(), anyMap(), anyLong())).thenAnswer(call -> {
            String tr = call.getArgument(1);
            Map<String, String> params = call.getArgument(2);
            String code = params.get("FID_INPUT_ISCD");
            var body = mapper.createObjectNode();
            assertThat(params.get("FID_COND_MRKT_DIV_CODE")).isEqualTo(tr.equals("FHKST66430300") ? "J" : "UN");
            switch (tr) {
                case "FHKST03010100" -> {
                    chartReads.incrementAndGet();
                    assertThat(params.get("FID_ORG_ADJ_PRC")).isEqualTo("0");
                    if (monitor.time.equals(OPEN) && code.equals("000003") && flakyChart.getAndIncrement() == 0)
                        return new KisApiService.ReadOnlySnapshot("PROVIDER_ERROR", monitor.time.toInstant(), body);
                    if (monitor.time.isAfter(OPEN) && code.equals("000002"))
                        return new KisApiService.ReadOnlySnapshot("PROVIDER_ERROR", monitor.time.toInstant(), body);
                    body.putObject("output1").put("stck_shrn_iscd", code);
                    body.set("output2", pages.computeIfAbsent(params.get("FID_INPUT_DATE_2"), this::chart));
                }
                case "FHKST01010100" -> body.putObject("output").put("stck_shrn_iscd", code)
                    .put("stck_oprc", 10000).put("stck_prpr", 10200).put("stck_hgpr", 10200)
                    .put("stck_lwpr", 9900).put("acml_vol", 2000).put("lstn_stcn", "50000000")
                    .put("whol_loan_rmnd_rate", "2.4").put("temp_stop_yn", "N");
                case "FHKST01010300" -> {
                    if (flakyTrade.getAndIncrement() == 0) throw new IllegalStateException("transient transport failure");
                    body.putArray("output").addObject().put("stck_cntg_hour", "090459")
                        .put("stck_prpr", 10200).put("tday_rltv", "105.4");
                }
                case "FHKST66430300" -> body.putArray("output").addObject().put("stac_yymm", "202512").put("bps", "5100");
                default -> throw new AssertionError(tr);
            }
            return new KisApiService.ReadOnlySnapshot("AVAILABLE", monitor.time.toInstant(), body);
        });
        try {
            monitor.scan();
            assertThat(chartReads.getAndSet(0)).isEqualTo(421 * 8);
            assertThat(monitor.diagnostics().phase()).isEqualTo("WARMED");
            assertThat(monitor.status().result()).isNull();
            verifyNoInteractions(history);
            monitor.time = OPEN;
            assertThat(monitor.status().status()).isEqualTo("WAITING");
            monitor.scan();
            assertThat(chartReads.getAndSet(0)).isEqualTo(422);
            assertThat(monitor.diagnostics()).isEqualTo(new FormulaLiveMonitor.Diagnostics(
                "PUBLISHED", OPEN.toInstant().toString(), OPEN.toInstant().toString(), 421, 421, 2, 2, 0, Map.of()));
            assertThat(monitor.requestRecovery()).isFalse();
            var live = monitor.status();
            assertThat(live.status()).isEqualTo("READY");
            assertThat(live.result().path("attempted").asInt()).isEqualTo(421);
            assertThat(live.result().path("oldest_observed_at").asText()).isEqualTo(OPEN.toInstant().toString());
            var row = live.result().at("/riemann/rows/0");
            assertThat(row.path("close").asInt()).isEqualTo(10200);
            assertThat(row.path("pbr").asDouble()).isEqualTo(2);
            assertThat(row.path("conditions").fieldNames()).toIterable().containsExactlyInAnyOrder("A","B","G","S","T");
            // Preserve the original chart prices separately from Riemann's later 10,200 re-quote.
            var quotes = new HashMap<String, FormulaHistoryService.Quote>();
            for (int i = 1; i <= 421; i++) {
                quotes.put("%06d".formatted(i), new FormulaHistoryService.Quote("test" + i, OPEN.toInstant(), 10100));
            }
            verify(history).capture(eq(OPEN.toLocalDate()), same(live.result()), eq(quotes));
            doThrow(new IllegalStateException("disk full")).when(history).capture(any(), any(), anyMap());
            monitor.time = OPEN.plusMinutes(2);
            monitor.scan();
            assertThat(monitor.diagnostics().retried()).isEqualTo(1);
            assertThat(monitor.diagnostics().recovered()).isZero();
            assertThat(monitor.diagnostics().failures()).containsEntry("CHART", 1).containsEntry("RIEMANN_UNVERIFIED", 1);
            assertThat(monitor.diagnostics().failures()).containsEntry("RIEMANN_TRADE", 1);
            assertThat(monitor.diagnostics().failures()).containsEntry("HISTORY_WRITE", 1);
            assertThat(monitor.requestRecovery()).isFalse();
            var partial = monitor.status();
            assertThat(partial.status()).isEqualTo("PARTIAL");
            assertThat(partial.result().path("input_count").asInt()).isEqualTo(420);
            verify(history).capture(eq(OPEN.toLocalDate()), same(partial.result()),
                argThat(prices -> prices.size() == 420 && !prices.containsKey("000002")));
            assertThat(partial.result().at("/riemann/missing").asInt()).isEqualTo(1);
            assertThat(partial.result().at("/riemann/rows")).isEmpty();
            monitor.time = OPEN.plusMinutes(9);
            assertThat(monitor.status().status()).isEqualTo("WAITING");
            assertThat(monitor.status().result()).isNull();
        } finally {
            monitor.stop();
        }
    }

    @Test
    void warmupRetriesOnlyUncachedCodesOnceInLaterSlotsWithinTheRetryBudget(@TempDir Path root) throws Exception {
        createInputs(root);
        var kis = mock(KisApiService.class);
        when(kis.isAvailable()).thenReturn(true);
        var monitor = new FormulaLiveMonitor(kis, mapper, root.toString(), "test-python", "universe.json", true) {
            ZonedDateTime time = OPEN.minusMinutes(30);
            @Override ZonedDateTime now() { return time; }
        };
        var reads = new TreeMap<String, Integer>();
        var pages = new HashMap<String, JsonNode>();
        when(kis.fetchVerifiedReadOnly(anyString(), anyString(), anyMap(), anyLong())).thenAnswer(call -> {
            Map<String, String> params = call.getArgument(2);
            String code = params.get("FID_INPUT_ISCD");
            reads.merge(code, 1, Integer::sum);
            var body = mapper.createObjectNode();
            if (monitor.time.equals(OPEN.minusMinutes(30)) && Integer.parseInt(code) <= 14)
                return new KisApiService.ReadOnlySnapshot("TOKEN_UNAVAILABLE", monitor.time.toInstant(), body);
            if (code.equals("000001"))
                return new KisApiService.ReadOnlySnapshot("PROVIDER_ERROR", monitor.time.toInstant(), body);
            body.putObject("output1").put("stck_shrn_iscd", code);
            body.set("output2", pages.computeIfAbsent(params.get("FID_INPUT_DATE_2"), this::chart));
            return new KisApiService.ReadOnlySnapshot("AVAILABLE", monitor.time.toInstant(), body);
        });
        try {
            monitor.scan();
            assertThat(reads).hasSize(421).containsEntry("000001", 1).containsEntry("000421", 8);
            assertThat(monitor.diagnostics().observed()).isEqualTo(407);
            assertThat(monitor.diagnostics().failures()).containsEntry("WARMUP_HISTORY", 14);
            reads.clear();
            monitor.time = monitor.time.plusMinutes(2);
            monitor.scan();
            assertThat(reads).hasSize(12).containsEntry("000001", 1).containsEntry("000012", 8);
            assertThat(monitor.diagnostics().retried()).isEqualTo(12);
            assertThat(monitor.diagnostics().recovered()).isEqualTo(11);
            assertThat(monitor.diagnostics().failures()).containsEntry("WARMUP_HISTORY", 3);
            reads.clear();
            monitor.time = monitor.time.plusMinutes(2);
            monitor.scan();
            assertThat(reads).containsOnlyKeys("000013", "000014");
            reads.clear();
            monitor.time = monitor.time.plusMinutes(2);
            monitor.scan();
            assertThat(reads).isEmpty();
            assertThat(monitor.diagnostics().observed()).isEqualTo(420);
            assertThat(monitor.diagnostics().failures()).containsOnlyKeys("WARMUP_HISTORY").containsEntry("WARMUP_HISTORY", 1);
            assertThat(monitor.status().result()).isNull();
        } finally {
            monitor.stop();
        }
    }

    @Test
    void rotatesDeferredCandidatesWithoutReplayingWithdrawnOnesOrChangingPublicationOrder(@TempDir Path root) throws Exception {
        createInputs(root);
        var kis = mock(KisApiService.class);
        when(kis.isAvailable()).thenReturn(true);
        var codes = List.of("000001", "000002", "000003", "000004");
        var quotes = new ArrayList<String>();
        var pages = new HashMap<String, JsonNode>();
        var monitor = new FormulaLiveMonitor(kis, mapper, root.toString(), "test-python", "universe.json", true) {
            int round;
            @Override ZonedDateTime now() { return OPEN.plusMinutes(round * 2L); }
            @Override JsonNode evaluate(Map<String, ?> payload) {
                var result = mapper.createObjectNode();
                if (payload.containsKey("recheck")) {
                    if (round != 3) for (var code : codes) result.putObject(code).put("passed", true).putObject("conditions");
                } else {
                    result.put("input_count", 421).put("archive_missing", 0);
                    var candidates = result.putObject("riemann").put("checked", 421).putArray("candidates");
                    for (String code : codes) {
                        if (round == 1 && code.equals("000003")) continue;
                        candidates.addObject().put("code", code);
                    }
                }
                return result;
            }
        };
        when(kis.fetchVerifiedReadOnly(anyString(), anyString(), anyMap(), anyLong())).thenAnswer(call -> {
            String tr = call.getArgument(1);
            Map<String, String> params = call.getArgument(2);
            String code = params.get("FID_INPUT_ISCD");
            var body = mapper.createObjectNode();
            var at = monitor.now().toInstant();
            switch (tr) {
                case "FHKST03010100" -> {
                    body.putObject("output1").put("stck_shrn_iscd", code);
                    body.set("output2", pages.computeIfAbsent(params.get("FID_INPUT_DATE_2"), this::chart));
                }
                case "FHKST01010100" -> {
                    quotes.add(code);
                    if (monitor.round < 2 || (monitor.round == 4 && code.equals("000004")))
                        return new KisApiService.ReadOnlySnapshot("BUDGET_EXCEEDED", at, body);
                    if (monitor.round == 3 && code.equals("000001")) break;
                    body.putObject("output").put("stck_shrn_iscd", code)
                        .put("stck_oprc", 10000).put("stck_prpr", 10200).put("stck_hgpr", 10200)
                        .put("stck_lwpr", 9900).put("acml_vol", 2000).put("lstn_stcn", "50000000")
                        .put("whol_loan_rmnd_rate", "2.4").put("temp_stop_yn", "N");
                }
                case "FHKST01010300" -> body.putArray("output").addObject()
                    .put("stck_cntg_hour", monitor.now().format(DateTimeFormatter.ofPattern("HHmmss")))
                    .put("stck_prpr", monitor.round == 3 && code.equals("000002") ? 10100 : 10200)
                    .put("tday_rltv", "105.4");
                case "FHKST66430300" -> body.putArray("output").addObject().put("stac_yymm", "202512")
                    .put("bps", monitor.round == 3 && code.equals("000003") ? "0" : "5100");
                default -> throw new AssertionError(tr);
            }
            return new KisApiService.ReadOnlySnapshot("AVAILABLE", at, body);
        });
        try {
            monitor.scan();
            assertThat(quotes).containsExactly("000001");
            assertThat(monitor.diagnostics().failures()).containsEntry("RIEMANN_BUDGET", 4).containsEntry("RIEMANN_UNVERIFIED", 4);
            monitor.round++;
            monitor.scan();
            assertThat(quotes).containsExactly("000001", "000002");
            assertThat(monitor.status().result().at("/riemann/missing").asInt()).isEqualTo(3);
            quotes.clear();
            monitor.round++;
            monitor.scan();
            assertThat(quotes).containsExactly("000004", "000001", "000002", "000003");
            assertThat(monitor.status().result().at("/riemann/rows").findValuesAsText("code")).isEqualTo(codes);
            assertThat(monitor.status().result().at("/riemann/missing").asInt()).isZero();
            assertThat(monitor.diagnostics().failures()).isEmpty();
            monitor.round++;
            monitor.scan();
            assertThat(monitor.status().result().at("/riemann/rows")).isEmpty();
            assertThat(monitor.diagnostics().failures()).isEqualTo(Map.of("RIEMANN_UNVERIFIED", 4, "RIEMANN_QUOTE", 1,
                "RIEMANN_PRICE_MISMATCH", 1, "RIEMANN_BPS", 1, "RIEMANN_RECHECK", 1));
            monitor.round++;
            monitor.scan();
            assertThat(monitor.diagnostics().failures()).isEqualTo(Map.of("RIEMANN_UNVERIFIED", 1, "RIEMANN_BUDGET", 1));
            quotes.clear();
            monitor.round++;
            monitor.scan();
            assertThat(quotes).containsExactly("000004", "000001", "000002", "000003");
            assertThat(monitor.status().result().at("/riemann/rows").findValuesAsText("code")).isEqualTo(codes);
        } finally {
            monitor.stop();
        }
    }

    @Test
    void reportsNoPublicationAndCapsRetriesEvenDuringProviderOutage(@TempDir Path root) throws Exception {
        createInputs(root);
        var kis = mock(KisApiService.class);
        when(kis.isAvailable()).thenReturn(true);
        var monitor = new FormulaLiveMonitor(kis, mapper, root.toString(), "test-python", "universe.json", true) {
            @Override ZonedDateTime now() { return OPEN; }
        };
        var reads = new HashMap<String, Integer>();
        when(kis.fetchVerifiedReadOnly(anyString(), anyString(), anyMap(), anyLong())).thenAnswer(call -> {
            Map<String,String> params = call.getArgument(2);
            String code = params.get("FID_INPUT_ISCD");
            reads.merge(code, 1, Integer::sum);
            String status = code.equals("000001") ? "TOKEN_UNAVAILABLE" : "PROVIDER_ERROR";
            return new KisApiService.ReadOnlySnapshot(status, OPEN.toInstant(), mapper.createObjectNode());
        });
        try {
            monitor.scan();
            assertThat(reads).hasSize(421).containsEntry("000001", 1);
            assertThat(Collections.frequency(reads.values(), 2)).isEqualTo(12);
            assertThat(Collections.max(reads.values())).isEqualTo(2);
            assertThat(monitor.diagnostics().phase()).isEqualTo("NO_DATA");
            assertThat(monitor.diagnostics().consecutiveFailures()).isEqualTo(1);
            assertThat(monitor.diagnostics().observed()).isZero();
            assertThat(monitor.diagnostics().failures()).containsEntry("TOKEN_UNAVAILABLE", 1);
            assertThat(monitor.status().status()).isEqualTo("WAITING");
            assertThat(monitor.status().result()).isNull();
            Files.writeString(root.resolve("universe.json"), "{}");
            assertThatThrownBy(monitor::scan).isInstanceOf(java.io.IOException.class);
            assertThat(monitor.diagnostics().phase()).isEqualTo("FAILED");
            assertThat(monitor.diagnostics().failures()).containsEntry("UNIVERSE", 1);
            assertThat(monitor.diagnostics().consecutiveFailures()).isEqualTo(2);
        } finally {
            monitor.stop();
        }
    }

    @Test
    void watchdogCannotBypassSessionConfigurationCooldownOrSingleWorker(@TempDir Path root) throws Exception {
        createInputs(root);
        var kis = mock(KisApiService.class);
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var invocations = new AtomicInteger();
        var monitor = new FormulaLiveMonitor(kis, mapper, root.toString(), "test-python", "universe.json", true) {
            volatile ZonedDateTime time = OPEN;
            @Override ZonedDateTime now() { return time; }
            @Override void scan() throws InterruptedException {
                invocations.incrementAndGet();
                entered.countDown();
                release.await(5, TimeUnit.SECONDS);
            }
        };
        try {
            assertThat(monitor.requestRecovery()).isFalse();
            when(kis.isAvailable()).thenReturn(true);
            monitor.time = OPEN.minusMinutes(15);
            assertThat(monitor.requestRecovery()).isFalse();
            monitor.time = OPEN;
            assertThat(monitor.requestRecovery()).isTrue();
            assertThat(entered.await(2, TimeUnit.SECONDS)).isTrue();
            monitor.scheduledScan();
            monitor.time = OPEN.plusMinutes(5);
            assertThat(monitor.requestRecovery()).isFalse();
            release.countDown();
            await().atMost(3, TimeUnit.SECONDS).until(() -> !monitor.status().running());
            monitor.time = OPEN.plusMinutes(4).plusSeconds(59);
            assertThat(monitor.requestRecovery()).isFalse();
            monitor.time = OPEN.plusMinutes(5);
            assertThat(monitor.requestRecovery()).isTrue();
            await().atMost(3, TimeUnit.SECONDS).until(() -> !monitor.status().running());
            assertThat(invocations.get()).isEqualTo(2);
        } finally {
            release.countDown();
            monitor.stop();
        }
    }

    private JsonNode chart(String end) {
        var bars = mapper.createArrayNode();
        var day = LocalDate.parse(end, DateTimeFormatter.BASIC_ISO_DATE);
        while (bars.size() < 100) {
            if (day.getDayOfWeek().getValue() <= 5) {
                bars.addObject().put("stck_bsop_date", day.format(DateTimeFormatter.BASIC_ISO_DATE))
                    .put("stck_oprc", 10000).put("stck_hgpr", 10100).put("stck_lwpr", 9900)
                    .put("stck_clpr", 10100).put("acml_vol", 1000);
            }
            day = day.minusDays(1);
        }
        return bars;
    }
}
