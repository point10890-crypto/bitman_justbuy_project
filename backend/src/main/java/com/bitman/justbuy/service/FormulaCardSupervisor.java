package com.bitman.justbuy.service;

import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.*;
import java.time.*;
import java.util.Map;
import java.util.UUID;

/** Local-only, one-way handoff to the unprivileged Windows browser worker.
 * The installer creates the protected inbox. Never accept commands from browser reports. */
@Service
public class FormulaCardSupervisor {
    private static final Logger log = LoggerFactory.getLogger(FormulaCardSupervisor.class);
    private final FormulaLiveMonitor monitor;
    private final FormulaProbeAccess access;
    private final ObjectMapper mapper;
    private final Path inbox;
    private Instant issued;
    private boolean active;
    private int sequence;

    public FormulaCardSupervisor(FormulaLiveMonitor monitor, FormulaProbeAccess access, ObjectMapper mapper,
            @Value("${bitman.formula.probe-dir:C:/Program Files/BitManFormula/inbox}") String directory) {
        this.monitor = monitor;
        this.access = access;
        this.mapper = mapper;
        this.inbox = Path.of(directory);
    }

    @Scheduled(initialDelay = 15_000, fixedDelay = 10_000)
    synchronized void supervise() {
        try {
            if (!inbox.isAbsolute() || !Files.isDirectory(inbox, LinkOption.NOFOLLOW_LINKS)
                    || !Files.isRegularFile(inbox.resolve("enabled"), LinkOption.NOFOLLOW_LINKS)) {
                if (active) stop();
                return;
            }
            tick(monitor.now());
        } catch (IOException | RuntimeException failure) {
            log.warn("Formula supervisor handoff failed ({})", failure.getClass().getSimpleName());
        }
    }

    private void tick(ZonedDateTime now) throws IOException {
        var time = now.toLocalTime();
        boolean window = KoreanMarketCalendar.isTradingDay(now.toLocalDate())
            && !time.isBefore(LocalTime.of(9, 0)) && time.isBefore(LocalTime.of(15, 34));
        var status = monitor.status();
        var diagnostics = monitor.diagnostics();
        boolean retry = FormulaLiveMonitor.inSession(now) && !time.isBefore(LocalTime.of(9, 10))
            && !status.running() && "WAITING".equals(status.status()) && monitor.requestRecovery();
        if (retry) log.warn("Formula UN catch-up scan requested");
        var at = now.toInstant();
        var state = Map.of("at", at.toString(), "pid", ProcessHandle.current().pid(),
            "window", window, "session", FormulaLiveMonitor.inSession(now),
            "diagnostics", diagnostics, "expected", status, "recovery", retry);
        // Keep even the liveness record private: it contains the actual selected rows.
        write("state.json", state);
        boolean manual = Files.deleteIfExists(inbox.resolve("check-now"));
        if (!active || manual || (window && (issued == null || !issued.plusSeconds(120).isAfter(at)))) {
            try {
                var job = Map.of("id", UUID.randomUUID().toString(), "at", at.toString(), "token", access.issue(),
                    "expected", status, "diagnostics", diagnostics, "poll", sequence % 2 == 0 ? "riemann" : "eight-signal");
                write("job.json", job);
            } catch (IOException | RuntimeException error) {
                access.revoke();
                throw error;
            }
            issued = at;
            sequence++;
            active = true;
        } else if (issued != null && !issued.plusSeconds(150).isAfter(at)) {
            access.revoke();
            Files.deleteIfExists(inbox.resolve("job.json"));
            issued = null;
        }
    }

    private void write(String name, Object value) throws IOException {
        Path tmp = Files.createTempFile(inbox, "write-", ".tmp");
        try {
            mapper.writeValue(tmp.toFile(), value);
            Files.move(tmp, inbox.resolve(name), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    @PreDestroy
    synchronized void stop() throws IOException {
        access.revoke();
        if (active) Files.deleteIfExists(inbox.resolve("job.json"));
        active = false;
        issued = null;
    }
}
