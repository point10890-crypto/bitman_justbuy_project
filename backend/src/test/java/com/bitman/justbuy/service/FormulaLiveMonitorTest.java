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
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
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

    @Test
    void warmsAllCodesWithoutPublishingThenRechecksMovingQuoteAndDropsMissingData(@TempDir Path root) throws Exception {
        var universe = mapper.createObjectNode().put("market", "UN");
        var active = universe.putArray("active");
        for (int i = 1; i <= 421; i++) active.addObject().put("code", "%06d".formatted(i)).put("name", "test" + i);
        mapper.writeValue(root.resolve("universe.json").toFile(), universe);
        Files.createFile(root.resolve("test-python"));
        var kis = mock(KisApiService.class);
        when(kis.isAvailable()).thenReturn(true);
        var chartReads = new AtomicInteger();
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
                    if (monitor.time.isAfter(OPEN) && code.equals("000002"))
                        return new KisApiService.ReadOnlySnapshot("PROVIDER_ERROR", monitor.time.toInstant(), body);
                    body.putObject("output1").put("stck_shrn_iscd", code);
                    body.set("output2", pages.computeIfAbsent(params.get("FID_INPUT_DATE_2"), this::chart));
                }
                case "FHKST01010100" -> body.putObject("output").put("stck_shrn_iscd", code)
                    .put("stck_oprc", 10000).put("stck_prpr", 10200).put("stck_hgpr", 10200)
                    .put("stck_lwpr", 9900).put("acml_vol", 2000).put("lstn_stcn", "50000000")
                    .put("whol_loan_rmnd_rate", "2.4").put("temp_stop_yn", "N");
                case "FHKST01010300" -> body.putArray("output").addObject().put("stck_cntg_hour", "090459")
                    .put("stck_prpr", 10200).put("tday_rltv", "105.4");
                case "FHKST66430300" -> body.putArray("output").addObject().put("stac_yymm", "202512").put("bps", "5100");
                default -> throw new AssertionError(tr);
            }
            return new KisApiService.ReadOnlySnapshot("AVAILABLE", monitor.time.toInstant(), body);
        });
        try {
            monitor.scan();
            assertThat(chartReads.getAndSet(0)).isEqualTo(421 * 8);
            assertThat(monitor.status().result()).isNull();
            monitor.time = OPEN;
            assertThat(monitor.status().status()).isEqualTo("WAITING");
            monitor.scan();
            assertThat(chartReads.getAndSet(0)).isEqualTo(421);
            var live = monitor.status();
            assertThat(live.status()).isEqualTo("READY");
            assertThat(live.result().path("attempted").asInt()).isEqualTo(421);
            assertThat(live.result().path("oldest_observed_at").asText()).isEqualTo(OPEN.toInstant().toString());
            var row = live.result().at("/riemann/rows/0");
            assertThat(row.path("close").asInt()).isEqualTo(10200);
            assertThat(row.path("pbr").asDouble()).isEqualTo(2);
            assertThat(row.path("conditions").fieldNames()).toIterable().containsExactlyInAnyOrder("A","B","G","S","T");
            monitor.time = OPEN.plusMinutes(2);
            monitor.scan();
            assertThat(monitor.status().status()).isEqualTo("PARTIAL");
            assertThat(monitor.status().result().path("input_count").asInt()).isEqualTo(420);
            assertThat(monitor.status().result().at("/riemann/missing").asInt()).isEqualTo(1);
            assertThat(monitor.status().result().at("/riemann/rows")).isEmpty();
            monitor.time = OPEN.plusMinutes(9);
            assertThat(monitor.status().status()).isEqualTo("WAITING");
            assertThat(monitor.status().result()).isNull();
        } finally {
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
