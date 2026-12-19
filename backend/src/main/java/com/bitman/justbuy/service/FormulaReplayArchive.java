package com.bitman.justbuy.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

/** Offline selector output only. Never insert replay results into live scans, marks or alerts. */
@Service
public class FormulaReplayArchive {
    private static final Logger log = LoggerFactory.getLogger(FormulaReplayArchive.class);
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final DateTimeFormatter DAY = DateTimeFormatter.BASIC_ISO_DATE;
    private final Path reports;
    private final Path saved;
    private final ObjectMapper mapper;
    private final NavigableMap<LocalDate, Replay> index = new TreeMap<>();
    private Instant reloadAt = Instant.MIN;

    public record Stock(String code, String name, int n, int wins, double rate, double avg) {}
    public record Replay(String date, String snapshotTime, String through, String environment,
                         int inputCount, List<Stock> rows) {}

    public FormulaReplayArchive(ObjectMapper mapper,
            @Value("${bitman.formula.root:C:/Kiwoom수식_Agent}") String root,
            @Value("${bitman.formula.replay-dir:data/formula-replays}") String directory) {
        this.mapper = mapper;
        reports = Path.of(root).resolve("backtest/reports/eight_selector");
        saved = Path.of(directory);
    }

    public synchronized Replay find(LocalDate day, boolean latest) {
        if (!Instant.now().isBefore(reloadAt)) {
            reloadAt = Instant.now().plusSeconds(60);
            index.clear();
            load(reports, true);
            load(saved, false);
        }
        var entry = index.floorEntry(day);
        return entry != null && (latest || entry.getKey().equals(day)) ? entry.getValue() : null;
    }

    private void load(Path directory, boolean original) {
        if (!Files.isDirectory(directory, NOFOLLOW_LINKS)) return;
        try (var files = Files.list(directory)) {
            for (Path path : files.sorted().toList()) {
                String name = path.getFileName().toString();
                if (original ? !name.matches("[0-9]{8}_[0-9]{8}_[0-9]{6}_[0-9]{6}")
                             : !name.matches("[0-9]{8}\\.json")) continue;
                if (original && !Files.isDirectory(path, NOFOLLOW_LINKS)) continue;
                Path file = original ? path.resolve("result.json") : path;
                try {
                    if (!Files.isRegularFile(file, NOFOLLOW_LINKS) || Files.size(file) > 4_194_304) continue;
                    Replay replay = parse(mapper.readTree(file.toFile()));
                    LocalDate day = LocalDate.parse(replay.date());
                    if (!name.startsWith(day.format(DAY))) continue;
                    var previous = index.get(day);
                    if (previous == null || !Instant.parse(replay.snapshotTime()).isBefore(Instant.parse(previous.snapshotTime()))) {
                        index.put(day, replay);
                    }
                } catch (IOException | RuntimeException badFile) {
                    log.warn("Ignoring invalid eight-signal report {}", name);
                }
            }
        } catch (IOException | RuntimeException failure) {
            log.warn("Eight-signal reports unavailable ({})", failure.getClass().getSimpleName());
        }
    }

    /** Retain new manual results before the controller releases its temporary work directory. */
    public synchronized void remember(JsonNode result) {
        try {
            Replay replay = parse(result);
            LocalDate day = LocalDate.parse(replay.date());
            var old = find(day, false);
            if (replay.equals(old) || old != null && Instant.parse(old.snapshotTime()).isAfter(Instant.parse(replay.snapshotTime()))) return;
            Files.createDirectories(saved);
            if (!Files.isDirectory(saved, NOFOLLOW_LINKS)) throw new IOException("Invalid replay directory");
            var temp = Files.createTempFile(saved, "selection-", ".tmp");
            try {
                mapper.writeValue(temp.toFile(), result);
                Files.move(temp, saved.resolve(day.format(DAY) + ".json"), StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING);
                index.put(day, replay);
            } finally {
                Files.deleteIfExists(temp);
            }
        } catch (IOException | RuntimeException failure) {
            log.warn("Could not retain eight-signal replay ({})", failure.getClass().getSimpleName());
        }
    }

    private static Replay parse(JsonNode result) {
        String environment = result.path("environment").asText();
        LocalDate day = LocalDate.parse(result.path("day").asText(), DAY);
        LocalDate through = LocalDate.parse(result.path("through").asText(), DAY);
        Instant at = Instant.parse(result.path("snapshot_time").asText());
        var rows = result.path("rows");
        int inputCount = result.path("input_count").asInt(-1);
        if (!"UN".equals(result.path("market").asText()) || !Set.of("paper","real").contains(environment)
            || !day.equals(at.atZone(KST).toLocalDate()) || !through.isBefore(day)
            || result.at("/rules/horizon").asInt() != 20 || !rows.isArray()
            || rows.size() != result.at("/counts/original").asInt(-1) || inputCount < 1 || rows.size() > inputCount) {
            throw new IllegalArgumentException("Invalid selector output");
        }
        var selected = new ArrayList<Stock>();
        var codes = new HashSet<String>();
        for (var row : rows) {
            if (!row.path("selected").isBoolean()) throw new IllegalArgumentException("Missing decision");
            if (!row.path("selected").booleanValue()) continue;
            String code = row.path("code").asText(), name = row.path("name").asText();
            var stats = row.at("/recent/all");
            if (!code.matches("[A-Z0-9]{6}") || name.isBlank() || !codes.add(code)
                || !row.path("common").booleanValue() || !row.path("passed").booleanValue()
                || !qualifies(stats, 20) || !qualifies(row.at("/archive/all"), 20)
                || !qualifies(row.at("/recent/spaced"), 1)
                || row.at("/recent/spaced/n").asInt() > stats.path("n").asInt()) {
                throw new IllegalArgumentException("Invalid selection");
            }
            selected.add(new Stock(code, name, stats.path("n").intValue(), stats.path("wins").intValue(),
                stats.path("rate").doubleValue(), stats.path("avg").doubleValue()));
        }
        if (selected.size() != result.at("/counts/selected").asInt(-1)) throw new IllegalArgumentException("Incomplete report");
        return new Replay(day.toString(), at.toString(), through.toString(), environment, inputCount, List.copyOf(selected));
    }

    private static boolean qualifies(JsonNode stats, int minimum) {
        int n = stats.path("n").intValue(), wins = stats.path("wins").intValue();
        double rate = stats.path("rate").doubleValue(), avg = stats.path("avg").doubleValue();
        return stats.path("n").isIntegralNumber() && stats.path("wins").isIntegralNumber()
            && n >= minimum && wins >= 0 && wins <= n && Double.isFinite(avg) && avg >= 3
            && rate >= 55 && rate <= 100 && Math.abs(rate - 100.0 * wins / n) <= 1e-8;
    }
}
