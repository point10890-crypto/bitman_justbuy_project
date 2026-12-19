package com.bitman.justbuy.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.support.CronExpression;

import java.time.LocalDate;
import java.time.ZonedDateTime;
import java.util.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class FormulaHistoryClosingTest {
    private static final ZonedDateTime READY = ZonedDateTime.parse("2026-12-18T20:15:00+09:00[Asia/Seoul]");
    private static final LocalDate FRIDAY = READY.toLocalDate();
    private final ObjectMapper mapper = new ObjectMapper();
    private final KisApiService kis = mock(KisApiService.class);
    private final FormulaHistoryService history = mock(FormulaHistoryService.class);

    private FormulaHistoryClosing service(ZonedDateTime time, boolean enabled) {
        return new FormulaHistoryClosing(kis, history, enabled) {
            @Override ZonedDateTime now() { return time; }
        };
    }

    private ObjectNode body(String code) {
        var value = mapper.createObjectNode();
        value.putObject("output1").put("stck_shrn_iscd", code);
        var rows = value.putArray("output2");
        rows.addObject().put("stck_bsop_date", "20261218").put("stck_oprc", "1000").put("stck_hgpr", "1100")
            .put("stck_lwpr", "900").put("stck_clpr", "1050").put("acml_vol", "300");
        rows.addObject().put("stck_bsop_date", "").put("stck_clpr", "");
        return value;
    }

    @Test
    void afterCompleteSessionOnlyAndCatchesUpOnNonTradingDaysAndBeforeOpen() throws Exception {
        var schedules = FormulaHistoryClosing.class.getDeclaredMethod("schedule").getAnnotationsByType(Scheduled.class);
        assertThat(schedules).allSatisfy(s -> assertThat(s.zone()).isEqualTo("Asia/Seoul"));
        assertThat(schedules).anySatisfy(s -> {
            var cron = CronExpression.parse(s.cron());
            assertThat(cron.next(READY.minusSeconds(1))).isEqualTo(READY);
            assertThat(cron.next(READY)).isEqualTo(READY.plusMinutes(20));
        });
        assertThat(FormulaHistoryClosing.target(READY.minusSeconds(1))).isNull();
        assertThat(FormulaHistoryClosing.target(READY)).isEqualTo(FRIDAY);
        assertThat(FormulaHistoryClosing.target(READY.plusDays(1))).isEqualTo(FRIDAY);
        assertThat(FormulaHistoryClosing.target(READY.plusDays(3).withHour(7))).isEqualTo(FRIDAY);
        assertThat(FormulaHistoryClosing.target(READY.plusDays(3).withHour(8))).isNull();
        assertThat(FormulaHistoryClosing.target(READY.plusWeeks(1))).isEqualTo(LocalDate.of(2026, 12, 24));
    }

    @Test
    void noKisReadsWhenDisabledDuringSessionOrWithoutPendingDetections() throws Exception {
        service(READY, false).refresh();
        service(READY.withHour(13), true).refresh();
        verifyNoInteractions(history);
        when(history.needsClosing(FRIDAY)).thenReturn(Set.of()).thenReturn(Set.of("bad", "../foo"));
        service(READY, true).refresh();
        service(READY, true).refresh();
        verifyNoInteractions(kis);
    }

    @Test
    void weekendRefreshReadsOnlyMissingSymbolsAndSavesUnadjustedUNCloses() throws Exception {
        var saturday = READY.plusDays(1);
        var job = service(saturday, true);
        when(kis.isAvailable()).thenReturn(true);
        when(history.needsClosing(FRIDAY)).thenReturn(Set.of("00000K", "000001"))
            .thenReturn(Set.of("00000K")).thenReturn(Set.of());
        var seen = new ArrayList<String>();
        when(kis.fetchVerifiedReadOnly(eq("/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice"),
            eq("FHKST03010100"), anyMap(), anyLong())).thenAnswer(call -> {
                Map<String, String> params = call.getArgument(2);
                String code = params.get("FID_INPUT_ISCD");
                assertThat(params).containsEntry("FID_COND_MRKT_DIV_CODE", "UN")
                    .containsEntry("FID_ORG_ADJ_PRC", "1").containsEntry("FID_PERIOD_DIV_CODE", "D")
                    .containsEntry("FID_INPUT_DATE_1", "20261218").containsEntry("FID_INPUT_DATE_2", "20261218");
                seen.add(code);
                String status = seen.size() == 2 ? "PROVIDER_ERROR" : "AVAILABLE";
                return new KisApiService.ReadOnlySnapshot(status, saturday.toInstant(), body(code));
            });
        job.refresh();
        job.refresh();
        job.refresh();
        assertThat(seen).containsExactly("000001", "00000K", "00000K");
        verify(history).saveClosing(FRIDAY, saturday.toInstant(), Map.of("000001", 1050L));
        verify(history).saveClosing(FRIDAY, saturday.toInstant(), Map.of("00000K", 1050L));
    }

    @ParameterizedTest
    @CsvSource({"stck_bsop_date,20261217", "stck_bsop_date,20261221", "acml_vol,0", "stck_clpr,-1",
        "stck_clpr,1050.1", "stck_clpr,1200", "stck_lwpr,0", "stck_oprc,0", "stck_hgpr,1040"})
    void refusesOtherSessionsAndInvalidOrUntradedBars(String key, String value) throws Exception {
        var body = body("000001");
        ((ObjectNode) body.at("/output2/0")).put(key, value);
        when(history.needsClosing(FRIDAY)).thenReturn(Set.of("000001"));
        when(kis.isAvailable()).thenReturn(true);
        when(kis.fetchVerifiedReadOnly(anyString(), anyString(), anyMap(), anyLong()))
            .thenReturn(new KisApiService.ReadOnlySnapshot("AVAILABLE", READY.toInstant(), body));
        service(READY, true).refresh();
        verify(history, never()).saveClosing(any(), any(), anyMap());
    }

    @Test
    void rejectsWrongSymbolDuplicateRowsStaleAndFutureResponses() throws Exception {
        when(history.needsClosing(FRIDAY)).thenReturn(Set.of("000001", "000002", "000003", "000004"));
        when(kis.isAvailable()).thenReturn(true);
        var at = READY.toInstant();
        var duplicate = body("000002");
        duplicate.withArray("output2").add(duplicate.at("/output2/0"));
        when(kis.fetchVerifiedReadOnly(anyString(), anyString(), anyMap(), anyLong())).thenReturn(
            new KisApiService.ReadOnlySnapshot("AVAILABLE", at, body("000999")),
            new KisApiService.ReadOnlySnapshot("AVAILABLE", at, duplicate),
            new KisApiService.ReadOnlySnapshot("AVAILABLE", at.minusSeconds(1), body("000003")),
            new KisApiService.ReadOnlySnapshot("AVAILABLE", at.plusSeconds(1), body("000004")));
        service(READY, true).refresh();
        verify(history, never()).saveClosing(any(), any(), anyMap());
    }

    @Test
    void limitsBatchesAndRotatesPastPersistentlyMissingSymbols() throws Exception {
        var codes = new HashSet<String>();
        for (int i = 1; i <= 421; i++) codes.add("%06d".formatted(i));
        when(history.needsClosing(FRIDAY)).thenReturn(codes);
        when(kis.isAvailable()).thenReturn(true);
        var seen = new ArrayList<String>();
        when(kis.fetchVerifiedReadOnly(anyString(), anyString(), anyMap(), anyLong())).thenAnswer(call -> {
            Map<String, String> params = call.getArgument(2);
            String code = params.get("FID_INPUT_ISCD");
            seen.add(code);
            return new KisApiService.ReadOnlySnapshot(seen.size() > 100 ? "PROVIDER_ERROR" : "AVAILABLE",
                READY.toInstant(), body(code));
        });
        var job = service(READY, true);
        job.refresh();
        assertThat(seen).hasSize(100);
        job.refresh();
        job.refresh();
        assertThat(seen).hasSize(108).doesNotHaveDuplicates().endsWith("000107", "000108");
    }

    @Test
    void runsOutsideSchedulerAndSkipsOverlappingInvocations() throws Exception {
        var job = service(READY, true);
        var started = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var saved = new CountDownLatch(1);
        when(history.needsClosing(FRIDAY)).thenAnswer(call -> {
            started.countDown();
            release.await();
            return Set.of("000001");
        });
        doAnswer(call -> { saved.countDown(); return null; }).when(history)
            .saveClosing(eq(FRIDAY), any(), anyMap());
        when(kis.isAvailable()).thenReturn(true);
        when(kis.fetchVerifiedReadOnly(anyString(), anyString(), anyMap(), anyLong()))
            .thenReturn(new KisApiService.ReadOnlySnapshot("AVAILABLE", READY.toInstant(), body("000001")));
        try {
            job.schedule();
            assertThat(started.await(30, TimeUnit.SECONDS)).isTrue();
            job.schedule();
            release.countDown();
            assertThat(saved.await(30, TimeUnit.SECONDS)).isTrue();
            verify(history).saveClosing(FRIDAY, READY.toInstant(), Map.of("000001", 1050L));
            verify(history).needsClosing(FRIDAY);
        } finally {
            release.countDown();
            job.stop();
        }
    }
}
