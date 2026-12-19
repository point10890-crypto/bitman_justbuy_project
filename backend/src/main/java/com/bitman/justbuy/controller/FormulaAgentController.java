package com.bitman.justbuy.controller;

import com.bitman.justbuy.service.FormulaReplayArchive;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

@RestController
public class FormulaAgentController {
    private final SubscriptionAccessGuard guard;
    private final ObjectMapper mapper;
    private final FormulaReplayArchive archive;
    private final Path project;
    private final Path python;
    private final List<String> inputArguments;
    private final Semaphore runSlot = new Semaphore(1);

    public FormulaAgentController(SubscriptionAccessGuard guard, ObjectMapper mapper, FormulaReplayArchive archive,
            @Value("${bitman.formula.root:C:/Kiwoom수식_Agent}") String root,
            @Value("${bitman.formula.python:kis-mcp/.venv/Scripts/python.exe}") String executable,
            @Value("${bitman.formula.snapshot:}") String snapshot,
            @Value("${bitman.formula.history:}") String history,
            @Value("${bitman.formula.through:}") String through) {
        this.guard = guard;
        this.mapper = mapper;
        this.archive = archive;
        this.project = Path.of(root).toAbsolutePath().normalize();
        this.python = project.resolve(executable);
        this.inputArguments = snapshot.isBlank() && history.isBlank() && through.isBlank() ? List.of("--replay")
            : List.of("--snapshot", snapshot, "--history", history, "--through", through);
    }

    @PostMapping({"/api/analysis/formula-agent", "/api/analysis/formula-agent/eight-signal/replay"})
    public JsonNode search(@AuthenticationPrincipal UUID userId) {
        guard.requirePro(userId);
        if (!Files.isRegularFile(python) || !Files.isRegularFile(project.resolve("backtest/eight_selector.py"))) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "서버에 선별기 또는 저장 자료 실행 환경이 준비되지 않았습니다.");
        }
        if (!runSlot.tryAcquire()) {
            throw new ApiException(HttpStatus.CONFLICT, "다른 수식 검색이 진행 중입니다. 잠시 후 다시 시도해 주세요.");
        }
        Path temporary = null;
        Process process = null;
        try {
            temporary = Files.createTempDirectory("bitman-formula-");
            Path output = temporary.resolve("result");
            var command = new ArrayList<>(List.of(python.toString(), "-X", "utf8", "-m", "backtest.eight_selector"));
            command.addAll(inputArguments);
            command.addAll(List.of("--out", output.toString()));
            process = new ProcessBuilder(command).directory(project.toFile())
                .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .redirectError(ProcessBuilder.Redirect.DISCARD).start();
            if (!process.waitFor(45, TimeUnit.SECONDS)) {
                throw new ApiException(HttpStatus.GATEWAY_TIMEOUT, "수식 검색 시간이 초과되었습니다.");
            }
            if (process.exitValue() != 0) throw unavailable();
            JsonNode result = mapper.readTree(output.resolve("result.json").toFile());
            if (result == null || !"UN".equals(result.path("market").asText())
                || !result.path("counts").path("selected").isIntegralNumber() || !result.path("rows").isArray()) {
                throw unavailable();
            }
            archive.remember(result);
            return result;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw unavailable();
        } catch (IOException failure) {
            throw unavailable();
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
            if (temporary != null) {
                for (String name : List.of("result/result.json", "result/selection.csv", "result", "")) {
                    try { Files.deleteIfExists(temporary.resolve(name)); }
                    catch (IOException ignored) { /* An interrupted worker may still be releasing files. */ }
                }
            }
            runSlot.release();
        }
    }

    private static ApiException unavailable() {
        return new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "저장 UN 자료를 읽거나 선별을 완료하지 못했습니다.");
    }
}
