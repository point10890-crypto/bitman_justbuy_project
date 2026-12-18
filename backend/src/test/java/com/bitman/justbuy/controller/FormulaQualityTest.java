package com.bitman.justbuy.controller;

import com.bitman.justbuy.condition.run.ConditionRunService;
import com.bitman.justbuy.service.AnalysisService;
import com.bitman.justbuy.service.ConditionSearchPipeline;
import com.bitman.justbuy.service.FormulaQualityService;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.test.util.ReflectionTestUtils;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

class FormulaQualityTest {
    @TempDir Path temp;
    private final ObjectMapper mapper = new ObjectMapper();
    private FormulaQualityService reader;
    private ObjectNode doc;
    private Path file;

    @BeforeEach void setup() throws Exception {
        reader = new FormulaQualityService(mapper, temp.resolve("inbox").toString());
        file = Files.createDirectory(temp.resolve("delivery")).resolve("quality.json");
        doc = (ObjectNode)mapper.readTree("""
            {"open":["card"],"password":"PRIVATE", "days":[
              {"day":"2025-01-02","scans":20,"partial":3,"failed":1,"cardChecks":14,"cardFailures":1,
               "incidents":2,"recoveries":1,"retries":3,"issues":[{"code":"CARD","count":1,"raw":"PRIVATE"}],
               "eight":{"detected":4,"sent":1,"unknown":1,"missed":1,"pending":1,"names":["PRIVATE"]},
               "riemann":{"detected":1,"sent":1,"unknown":0,"missed":0,"pending":0}}]}
            """);
        doc.put("updatedAt", System.currentTimeMillis());
    }

    @Test void onlyTheAdminProjectionCanIncludeCounters() throws Exception {
        var controller = new AdminController(null, mock(AnalysisService.class), mock(ConditionSearchPipeline.class),
            List.of(), null, null, null, new ConditionRunService());
        ReflectionTestUtils.setField(controller, "formulaQualityService", reader);
        Files.writeString(file.resolveSibling("ledger.json"), doc.toString());
        assertThat(controller.getSystemStatus().getBody()).doesNotContainKey("formulaQuality");
        Files.writeString(file, doc.toString());
        var response = controller.getSystemStatus();
        assertThat(response.getHeaders().getCacheControl()).contains("no-store");
        assertThat(AdminController.class.getAnnotation(PreAuthorize.class).value()).contains("hasRole('ADMIN')");
        var report = (FormulaQualityService.Summary)response.getBody().get("formulaQuality");
        assertThat(report.open()).containsExactly("card");
        assertThat(report.days().getFirst().eight().missed()).isOne();
        assertThat(report.stale()).isFalse();
        assertThat(mapper.writeValueAsString(report)).doesNotContain("PRIVATE", "password", "names");
    }

    @Test void staleWorkerAndNoMarketHistoryRemainDistinctFromSuccessfulScans() throws Exception {
        doc.put("updatedAt", System.currentTimeMillis() - 200000);
        doc.putArray("days");
        Files.writeString(file, doc.toString());
        var report = reader.read().orElseThrow();
        assertThat(report.stale()).isTrue();
        assertThat(report.days()).isEmpty();
    }

    @Test void malformedReportsNeverPretendToBeHealthy() throws Exception {
        for (String invalid : List.of("{", "", "x".repeat(32769), doc.toString().replace("CARD", "PRIVATE"),
                doc.toString().replace("\"missed\":1", "\"missed\":0"),
                doc.toString().replace("\"partial\":3", "\"partial\":23"),
                doc.toString().replace("\"scans\":20", "\"scans\":\"20\""),
                doc.toString().replace("2025-01-02", "2025-02-31"))) {
            Files.writeString(file, invalid);
            assertThat(reader.read()).isEmpty();
        }
    }
}
