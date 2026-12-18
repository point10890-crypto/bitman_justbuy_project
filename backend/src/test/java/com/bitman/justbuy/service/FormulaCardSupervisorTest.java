package com.bitman.justbuy.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.ZonedDateTime;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class FormulaCardSupervisorTest {
    private static final ZonedDateTime OPEN = ZonedDateTime.parse("2026-12-21T09:00:00+09:00[Asia/Seoul]");
    private final ObjectMapper mapper = new ObjectMapper();
    private final FormulaLiveMonitor monitor = mock(FormulaLiveMonitor.class);
    // The capability clock stays fixed so expiry here must be an explicit supervisor revocation.
    private final FormulaProbeAccess access = new FormulaProbeAccess(() -> 0L);
    @TempDir Path inbox;
    private FormulaCardSupervisor supervisor;

    @BeforeEach
    void prepare() {
        supervisor = new FormulaCardSupervisor(monitor, access, mapper, inbox.toString());
        when(monitor.diagnostics()).thenReturn(new FormulaLiveMonitor.Diagnostics(
            "IDLE", null, null, 0, 0, 0, 0, 0, Map.of()));
    }

    private JsonNode tick(ZonedDateTime now, String status, boolean running) throws IOException {
        when(monitor.now()).thenReturn(now);
        when(monitor.status()).thenReturn(new FormulaLiveMonitor.Status(status, 421, running, null));
        supervisor.supervise();
        var state = mapper.readTree(inbox.resolve("state.json").toFile());
        assertThat(state.path("at").asText()).isEqualTo(now.toInstant().toString());
        assertThat(state.at("/expected/status").asText()).isEqualTo(status);
        assertThat(state.toString()).doesNotContain("\"token\"", FormulaProbeAccess.PREFIX);
        return state;
    }

    private JsonNode job() throws IOException {
        return mapper.readTree(inbox.resolve("job.json").toFile());
    }

    @Test
    void requiresOptInAndRevokesTheCurrentJobWhenDisabled() throws IOException {
        supervisor.supervise();
        assertThat(inbox).isEmptyDirectory();
        verifyNoInteractions(monitor);

        var flag = Files.createFile(inbox.resolve("enabled"));
        tick(OPEN, "CLOSED", false);
        var token = job().path("token").asText();
        assertThat(access.accepts(token)).isTrue();
        Files.delete(flag);
        supervisor.supervise();
        assertThat(access.accepts(token)).isFalse();
        assertThat(inbox.resolve("job.json")).doesNotExist();
    }

    @Test
    void afterHoursBootJobExpiresWithoutReissueUntilExplicitlyRequested() throws IOException {
        Files.createFile(inbox.resolve("enabled"));
        var evening = OPEN.plusHours(9);
        assertThat(tick(evening, "CLOSED", false).path("window").asBoolean()).isFalse();
        var first = job();
        var token = first.path("token").asText();
        assertThat(access.accepts(token)).isTrue();
        tick(evening.plusSeconds(149), "CLOSED", false);
        assertThat(job().equals(first)).isTrue();
        assertThat(access.accepts(token)).isTrue();
        tick(evening.plusSeconds(150), "CLOSED", false);
        assertThat(access.accepts(token)).isFalse();
        assertThat(inbox.resolve("job.json")).doesNotExist();
        tick(evening.plusMinutes(10), "CLOSED", false);
        assertThat(inbox.resolve("job.json")).doesNotExist();

        var manual = Files.createFile(inbox.resolve("check-now"));
        tick(evening.plusMinutes(11), "CLOSED", false);
        assertThat(manual).doesNotExist();
        var replacement = job().path("token").asText();
        assertThat(access.accepts(replacement)).isTrue();
        tick(evening.plusMinutes(12), "CLOSED", false);
        assertThat(access.accepts(replacement)).isTrue();
        supervisor.stop();
        assertThat(inbox.resolve("job.json")).doesNotExist();
        assertThat(access.accepts(replacement)).isFalse();
        verify(monitor, never()).requestRecovery();
    }

    @Test
    void publishesEveryTwoMinutesAndStopsAfterTheClosingCheck() throws IOException {
        Files.createFile(inbox.resolve("enabled"));
        var state = tick(OPEN, "CLOSED", false);
        assertThat(state.path("window").asBoolean()).isTrue();
        assertThat(state.path("session").asBoolean()).isFalse();
        var first = job();
        assertThat(first.path("poll").asText()).isEqualTo("riemann");
        tick(OPEN.plusSeconds(119), "CLOSED", false);
        assertThat(job().equals(first)).isTrue();
        var next = tick(OPEN.plusSeconds(120), "CLOSED", false);
        assertThat(job().path("poll").asText()).isEqualTo("eight-signal");
        assertThat(job().path("id")).isNotEqualTo(first.path("id"));
        assertThat(job().path("expected")).isEqualTo(next.path("expected"));
        assertThat(access.accepts(first.path("token").asText())).isFalse();

        var closing = OPEN.plusHours(6).plusMinutes(32);
        var last = tick(closing, "CLOSED", false);
        assertThat(last.path("session").asBoolean()).isFalse();
        assertThat(last.path("window").asBoolean()).isTrue();
        var token = job().path("token").asText();
        assertThat(tick(closing.plusMinutes(2), "CLOSED", false).path("window").asBoolean()).isFalse();
        assertThat(access.accepts(token)).isTrue();
        tick(closing.plusSeconds(150), "CLOSED", false);
        assertThat(access.accepts(token)).isFalse();
        assertThat(inbox.resolve("job.json")).doesNotExist();
    }

    @Test
    void requestsRecoveryOnlyForAnIdleWaitingScanFrom0910UntilSessionEnd() throws IOException {
        Files.createFile(inbox.resolve("enabled"));
        when(monitor.requestRecovery()).thenReturn(true);
        var cutoff = OPEN.plusMinutes(10);
        assertThat(tick(cutoff.minusSeconds(1), "WAITING", false).path("recovery").asBoolean()).isFalse();
        assertThat(tick(cutoff, "WAITING", false).path("recovery").asBoolean()).isTrue();
        tick(cutoff.plusSeconds(10), "WAITING", true);
        tick(cutoff.plusMinutes(1), "PARTIAL", false);
        tick(cutoff.plusMinutes(2), "READY", false);
        tick(cutoff.plusMinutes(3), "UNAVAILABLE", false);
        tick(OPEN.plusHours(6).plusMinutes(30), "WAITING", false);
        tick(cutoff.plusDays(4), "WAITING", false); // Christmas closure.
        verify(monitor, times(1)).requestRecovery();
    }
}
