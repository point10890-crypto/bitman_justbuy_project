package com.bitman.justbuy.controller;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.bitman.justbuy.service.FormulaReplayArchive;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.UUID;
import java.util.stream.StreamSupport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assumptions.assumeTrue;
import static org.mockito.Mockito.*;

class FormulaAgentControllerTest {
    @Test
    void reportsMissingRuntimeAfterCheckingAccess() {
        var guard = mock(SubscriptionAccessGuard.class);
        var controller = new FormulaAgentController(guard, new ObjectMapper(), mock(FormulaReplayArchive.class),
            ".", "missing-formula-python", "", "", "");
        var user = UUID.randomUUID();

        assertThatThrownBy(() -> controller.search(user)).isInstanceOf(ApiException.class)
            .hasMessageContaining("실행 환경이 준비되지 않았습니다");
        verify(guard).requirePro(user);
    }

    @Test
    void replaysTheLocalHandoffThroughTheAppController(@TempDir Path privateData) {
        var root = Path.of("C:/Kiwoom수식_Agent");
        var python = "kis-mcp/.venv/Scripts/python.exe";
        assumeTrue(Files.isRegularFile(root.resolve(python)) && Files.isRegularFile(root.resolve("backtest/eight_selector.py")));
        var archive = new FormulaReplayArchive(new ObjectMapper(), privateData.toString(),
            privateData.resolve("recorded").toString());
        var controller = new FormulaAgentController(mock(SubscriptionAccessGuard.class), new ObjectMapper(), archive,
            root.toString(), python, "", "", "");

        var result = controller.search(UUID.randomUUID());

        assertThat(result.path("market").asText()).isEqualTo("UN");
        assertThat(result.path("snapshot_sha256").asText()).matches("[a-f0-9]{64}");
        var selected = StreamSupport.stream(result.path("rows").spliterator(), false).filter(row -> row.path("selected").asBoolean())
            .map(row -> row.path("code").asText()).toList();
        assertThat(selected).containsExactly("080580", "010120", "183300", "000250", "083650");
        assertThat(result.path("counts").path("selected").asInt()).isEqualTo(selected.size());
        var date = LocalDate.parse(result.path("day").asText(), DateTimeFormatter.BASIC_ISO_DATE);
        assertThat(archive.find(date, false).rows()).extracting(FormulaReplayArchive.Stock::code)
            .containsExactlyElementsOf(selected);
    }
}
