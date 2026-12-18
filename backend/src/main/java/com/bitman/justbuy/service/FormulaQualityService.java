package com.bitman.justbuy.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/** Bounded, read-only projection of the MiniPC worker's aggregate report. Never read the delivery ledger. */
@Service
public class FormulaQualityService {
    private static final int MAX_BYTES = 32768;
    private static final Set<String> OPEN = Set.of("heartbeat", "scan", "coverage", "card", "transport");
    private static final Set<String> CAUSES = Set.of("HEARTBEAT", "SCAN", "COVERAGE", "CARD", "TRANSPORT",
        "RETRY", "MISSED", "UNCONFIRMED", "WARMUP_HISTORY", "CHART", "HISTORY", "NO_SESSION_BAR", "STALE",
        "TECHNICAL_RECHECK", "TOKEN_UNAVAILABLE", "EVALUATOR", "UNIVERSE", "RIEMANN", "RIEMANN_BUDGET",
        "RIEMANN_STALE", "RIEMANN_QUOTE", "RIEMANN_TRADE", "RIEMANN_PRICE_MISMATCH", "RIEMANN_BPS", "RIEMANN_RECHECK");
    private final ObjectMapper mapper;
    private final Path file;

    public record Stats(int detected, int sent, int unknown, int missed, int pending) {}
    public record Issue(String code, int count) {}
    public record Day(String day, int scans, int partial, int failed, int cardChecks, int cardFailures,
                      int incidents, int recoveries, int retries, Stats eight, Stats riemann, List<Issue> issues) {}
    public record Summary(long updatedAt, boolean stale, List<String> open, List<Day> days) {}

    public FormulaQualityService(ObjectMapper mapper,
            @Value("${bitman.formula.probe-dir:C:/Program Files/BitManFormula/inbox}") String inbox) {
        this.mapper = mapper;
        this.file = Path.of(inbox).toAbsolutePath().normalize().resolveSibling("delivery").resolve("quality.json");
    }

    public Optional<Summary> read() {
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.isSymbolicLink(file.getParent())) {
            return Optional.empty();
        }
        try (var input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
            byte[] data = input.readNBytes(MAX_BYTES + 1);
            require(data.length <= MAX_BYTES);
            JsonNode doc = mapper.readTree(data);
            long now = System.currentTimeMillis();
            var stamp = doc.path("updatedAt");
            require(stamp.isIntegralNumber() && stamp.canConvertToLong());
            long updated = stamp.longValue();
            require(updated > 0 && updated <= now + 5000);
            var open = new ArrayList<String>();
            for (var item : array(doc, "open", OPEN.size())) {
                String key = item.asText();
                require(OPEN.contains(key) && !open.contains(key));
                open.add(key);
            }
            var days = new ArrayList<Day>();
            var previous = Instant.ofEpochMilli(now).atZone(ZoneId.of("Asia/Seoul")).toLocalDate().plusDays(1);
            for (var row : array(doc, "days", 7)) {
                LocalDate date = LocalDate.parse(row.path("day").asText());
                require(date.isBefore(previous));
                previous = date;
                var issues = new ArrayList<Issue>();
                var keys = new HashSet<String>();
                for (var issue : array(row, "issues", CAUSES.size())) {
                    String key = issue.path("code").asText();
                    int count = count(issue, "count");
                    require(CAUSES.contains(key) && keys.add(key) && count > 0);
                    issues.add(new Issue(key, count));
                }
                var day = new Day(date.toString(), count(row, "scans"), count(row, "partial"), count(row, "failed"),
                    count(row, "cardChecks"), count(row, "cardFailures"), count(row, "incidents"),
                    count(row, "recoveries"), count(row, "retries"), stats(row.path("eight")),
                    stats(row.path("riemann")), issues);
                require(day.partial + day.failed <= day.scans && day.cardFailures <= day.cardChecks);
                days.add(day);
            }
            return Optional.of(new Summary(updated, now - updated > 150000, open, days));
        } catch (IOException | RuntimeException ignored) {
            // No fabricated zeroes, partial data, raw JSON or file paths in the admin response.
            return Optional.empty();
        }
    }

    private static JsonNode array(JsonNode doc, String key, int limit) {
        var value = doc.path(key);
        require(value.isArray() && value.size() <= limit);
        return value;
    }

    private static Stats stats(JsonNode row) {
        var s = new Stats(count(row, "detected"), count(row, "sent"), count(row, "unknown"),
            count(row, "missed"), count(row, "pending"));
        require(s.detected <= 421 && s.detected == s.sent + s.unknown + s.missed + s.pending);
        return s;
    }

    private static int count(JsonNode doc, String key) {
        var value = doc.path(key);
        require(value.isIntegralNumber() && value.canConvertToInt() && value.intValue() >= 0 && value.intValue() <= 100000);
        return value.intValue();
    }

    private static void require(boolean valid) {
        if (!valid) throw new IllegalArgumentException();
    }
}
