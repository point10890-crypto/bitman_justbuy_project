package com.bitman.justbuy.service;

import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.math.BigDecimal;
import java.math.MathContext;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

@Service
public class FormulaLiveMonitor {
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final DateTimeFormatter DAY = DateTimeFormatter.BASIC_ISO_DATE;
    private static final Duration FRESHNESS = Duration.ofMinutes(6);
    private static final int HISTORY = 750;
    private static final String CHART = "/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice";
    private final KisApiService kis;
    private final ObjectMapper mapper;
    private final Path root;
    private final Path python;
    private final Path universeFile;
    private final String program;
    private final boolean enabled;
    private final AtomicBoolean running = new AtomicBoolean();
    private final java.util.concurrent.ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Map<String, List<Bar>> histories = new HashMap<>();
    private final Map<String, Observation> observations = new LinkedHashMap<>();
    private LocalDate session;
    private int cursor;
    private volatile Published published;

    private record Stock(String code, String name) {}
    private record Bar(String date, long open, long high, long low, long close, long volume) {}
    private record Page(List<Bar> bars, Instant fetchedAt) {}
    private record Observation(String code, String name,
            @com.fasterxml.jackson.annotation.JsonFormat(shape = com.fasterxml.jackson.annotation.JsonFormat.Shape.STRING)
            Instant observed_at, List<Bar> bars) {}
    private record Published(LocalDate day, int expected, Instant oldest, JsonNode result) {}
    public record Status(String status, int universe, boolean running, JsonNode result) {}

    public FormulaLiveMonitor(KisApiService kis, ObjectMapper mapper,
            @Value("${bitman.formula.root:C:/Kiwoom수식_Agent}") String root,
            @Value("${bitman.formula.python:kis-mcp/.venv/Scripts/python.exe}") String executable,
            @Value("${bitman.formula.live-universe:backtest/reports/eight_case_20261218/refresh_110554.json}") String universe,
            @Value("${bitman.formula.live-enabled:true}") boolean enabled) throws IOException {
        this.kis = kis;
        this.mapper = mapper;
        this.root = Path.of(root).toAbsolutePath().normalize();
        this.python = this.root.resolve(executable);
        this.universeFile = this.root.resolve(universe);
        this.enabled = enabled;
        this.program = script("formula-riemann.py") + "\n" + script("formula-live.py");
    }

    private static String script(String name) throws IOException {
        try (var stream = new ClassPathResource(name).getInputStream()) {
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    public Status status() {
        var now = ZonedDateTime.now(KST);
        var latest = published;
        boolean sameDay = latest != null && latest.day().equals(now.toLocalDate());
        if (!enabled || !Files.isRegularFile(python) || !Files.isRegularFile(universeFile) || !kis.isAvailable()) {
            return new Status("UNAVAILABLE", 421, false, null);
        }
        if (!inSession(now)) return new Status("CLOSED", 421, running.get(), sameDay ? latest.result() : null);
        if (!sameDay || latest.oldest().isBefore(now.toInstant().minus(FRESHNESS))) {
            return new Status("WAITING", 421, running.get(), null);
        }
        String state = latest.result().path("input_count").asInt() == latest.expected()
            && latest.result().path("archive_missing").asInt() == 0 ? "READY" : "PARTIAL";
        return new Status(state, latest.expected(), running.get(), latest.result());
    }

    @Scheduled(fixedRate = 120_000, initialDelay = 15_000)
    void scheduledScan() {
        if (!enabled || !inSession(ZonedDateTime.now(KST)) || !kis.isAvailable()
            || !Files.isRegularFile(python) || !Files.isRegularFile(universeFile) || !running.compareAndSet(false, true)) return;
        worker.submit(() -> {
            try { scan(); }
            catch (IOException | RuntimeException failure) {
                org.slf4j.LoggerFactory.getLogger(FormulaLiveMonitor.class)
                    .warn("Formula UN scan incomplete ({})", failure.getClass().getSimpleName());
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            } finally {
                running.set(false);
            }
        });
    }

    private void scan() throws IOException, InterruptedException {
        LocalDate day = LocalDate.now(KST);
        LocalDate previous = KoreanMarketCalendar.previousTradingDay(day);
        var universe = universe();
        if (!day.equals(session)) {
            session = day;
            cursor = 0;
            histories.clear();
            observations.clear();
        }
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(95);
        for (int visited = 0; visited < universe.size()
                && deadline - System.nanoTime() > TimeUnit.SECONDS.toNanos(4)
                && inSession(ZonedDateTime.now(KST)); visited++) {
            var stock = universe.get(cursor);
            cursor = (cursor + 1) % universe.size();
            var measured = observe(stock, day, previous, deadline);
            if (measured != null) observations.put(stock.code(), measured);
            else observations.remove(stock.code());
        }
        Instant finish = Instant.now();
        observations.values().removeIf(row -> row.observed_at().isBefore(finish.minus(FRESHNESS).plusSeconds(25)));
        if (observations.isEmpty()) return;
        var result = evaluate(Map.of("day", day.format(DAY), "through", previous.format(DAY),
            "finished", finish.toString(), "rows", observations.values()));
        verifyRiemann(result.path("riemann"), day);
        var oldest = observations.values().stream().map(Observation::observed_at).min(Comparator.naturalOrder()).orElseThrow();
        published = new Published(day, universe.size(), oldest, result);
    }

    private void verifyRiemann(JsonNode value, LocalDate day) {
        if (!(value instanceof com.fasterxml.jackson.databind.node.ObjectNode riemann)) return;
        var candidates = riemann.remove("candidates");
        var rows = riemann.putArray("rows");
        if (candidates == null || !candidates.isArray()) return;
        riemann.put("technical", candidates.size());
        int missing = 0;
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        for (var candidate : candidates) {
            var result = verifyCandidate(candidate, day, deadline);
            if (result == null) missing++;
            else if (result.path("passed").asBoolean()) rows.add(result);
        }
        riemann.put("missing", missing);
    }

    private JsonNode verifyCandidate(JsonNode candidate, LocalDate day, long deadline) {
        String code = candidate.path("code").asText();
        long close = candidate.path("close").asLong();
        var observed = Instant.parse(candidate.path("observed_at").asText());
        var now = ZonedDateTime.now(KST);
        if (!code.matches("[0-9A-Z]{6}") || close <= 0 || !inSession(now)
            || observed.isBefore(now.toInstant().minusSeconds(120))
            || deadline - System.nanoTime() <= TimeUnit.SECONDS.toNanos(4)) return null;

        var request = Map.of("FID_COND_MRKT_DIV_CODE", "UN", "FID_INPUT_ISCD", code);
        var quote = kis.fetchVerifiedReadOnly("/uapi/domestic-stock/v1/quotations/inquire-price", "FHKST01010100", request, deadline);
        if (!"AVAILABLE".equals(quote.status())) return null;
        var q = quote.body().path("output");
        if (!code.equals(q.path("stck_shrn_iscd").asText()) || q.path("stck_prpr").asLong() != close
            || "Y".equals(q.path("temp_stop_yn").asText())) return null;
        var shares = decimal(q.path("lstn_stcn"));
        var credit = decimal(q.path("whol_loan_rmnd_rate"));
        if (shares == null || shares.signum() <= 0 || credit == null) return null;
        var cap = shares.multiply(BigDecimal.valueOf(close));
        boolean a = cap.compareTo(BigDecimal.valueOf(500_000_000_000L)) >= 0;
        boolean t = between(credit, 0, 10);
        if (!a || !t) return mapper.createObjectNode().put("passed", false);

        var trades = kis.fetchVerifiedReadOnly("/uapi/domestic-stock/v1/quotations/inquire-ccnl", "FHKST01010300", request, deadline);
        if (!"AVAILABLE".equals(trades.status())) return null;
        LocalTime tradeTime = null;
        BigDecimal strength = null;
        long tradePrice = 0;
        for (var trade : trades.body().path("output")) {
            try {
                var time = LocalTime.parse(trade.path("stck_cntg_hour").asText(), DateTimeFormatter.ofPattern("HHmmss"));
                var relative = decimal(trade.path("tday_rltv"));
                var instant = day.atTime(time).atZone(KST).toInstant();
                if (!instant.isAfter(trades.fetchedAt()) && !instant.isBefore(trades.fetchedAt().minusSeconds(90))
                    && (tradeTime == null || time.isAfter(tradeTime))) {
                    tradeTime = time;
                    strength = relative;
                    tradePrice = trade.path("stck_prpr").asLong();
                }
            } catch (DateTimeException ignored) { /* Unusable trade timestamp. */ }
        }
        if (strength == null || tradePrice != close) return null;
        if (!between(strength, 100, 1000)) return mapper.createObjectNode().put("passed", false);

        var annual = kis.fetchVerifiedReadOnly("/uapi/domestic-stock/v1/finance/financial-ratio", "FHKST66430300",
            Map.of("FID_DIV_CLS_CODE", "0", "FID_COND_MRKT_DIV_CODE", "J", "FID_INPUT_ISCD", code), deadline);
        if (!"AVAILABLE".equals(annual.status())) return null;
        String period = "";
        BigDecimal bps = null;
        for (var row : annual.body().path("output")) {
            String month = row.path("stac_yymm").asText();
            try {
                if (YearMonth.parse(month, DateTimeFormatter.ofPattern("uuuuMM")).atEndOfMonth().isBefore(day)
                    && month.compareTo(period) > 0) {
                    period = month;
                    bps = decimal(row.path("bps"));
                }
            } catch (DateTimeException ignored) { /* Unusable fiscal period. */ }
        }
        if (bps == null || bps.signum() == 0) return null;
        var pbr = BigDecimal.valueOf(close).divide(bps, MathContext.DECIMAL128);
        if (!between(pbr, -10, 10)) return mapper.createObjectNode().put("passed", false);

        var output = (com.fasterxml.jackson.databind.node.ObjectNode) candidate.deepCopy();
        var conditions = (com.fasterxml.jackson.databind.node.ObjectNode) output.path("conditions");
        for (String key : List.of("A", "G", "S", "T")) conditions.put(key, true);
        return output.put("passed", true).put("market_cap", cap).put("strength", strength)
            .put("pbr", pbr).put("fiscal_period", period).put("credit_ratio", credit)
            .put("trade_time", day.atTime(tradeTime).atZone(KST).toInstant().toString());
    }

    private static BigDecimal decimal(JsonNode node) {
        String value = node.asText();
        return value.matches("[+-]?[0-9]{1,18}(?:\\.[0-9]{1,12})?") ? new BigDecimal(value) : null;
    }

    private static boolean between(BigDecimal value, long low, long high) {
        return value.compareTo(BigDecimal.valueOf(low)) >= 0 && value.compareTo(BigDecimal.valueOf(high)) <= 0;
    }

    private List<Stock> universe() throws IOException {
        var doc = mapper.readTree(universeFile.toFile());
        var stocks = new LinkedHashMap<String, Stock>();
        if ("UN".equals(doc.path("market").asText())) for (var row : doc.path("active")) {
            String code = row.path("code").asText();
            String name = row.path("name").asText();
            if (code.matches("[0-9A-Z]{6}") && !name.isBlank()) stocks.put(code, new Stock(code, name));
        }
        if (stocks.size() != 421 || doc.path("active").size() != stocks.size()) throw new IOException("Invalid UN universe");
        return List.copyOf(stocks.values());
    }

    private Observation observe(Stock stock, LocalDate day, LocalDate previous, long deadline) {
        Page page = page(stock.code(), day, deadline);
        if (page == null || page.bars().size() < 2) return null;
        Bar forming = page.bars().getFirst();
        var recent = page.bars().subList(1, page.bars().size());
        if (!forming.date().equals(day.format(DAY)) || forming.volume() == 0
            || !recent.getFirst().date().equals(previous.format(DAY))) return null;
        var history = histories.get(stock.code());
        if (history == null || history.size() < recent.size() || !history.subList(0, recent.size()).equals(recent)) {
            var bars = new ArrayList<>(recent);
            while (bars.size() < HISTORY) {
                var end = LocalDate.parse(bars.getLast().date(), DAY).minusDays(1);
                var older = page(stock.code(), end, deadline);
                if (older == null) return null;
                if (older.bars().isEmpty()) break;
                bars.addAll(older.bars());
            }
            if (bars.size() < 250) return null;
            history = List.copyOf(bars.subList(0, Math.min(bars.size(), HISTORY)));
            histories.put(stock.code(), history);
        }
        var ordered = new ArrayList<>(history.reversed());
        ordered.add(forming);
        return new Observation(stock.code(), stock.name(), page.fetchedAt(), ordered);
    }

    private Page page(String code, LocalDate end, long deadline) {
        var response = kis.fetchVerifiedReadOnly(CHART, "FHKST03010100", Map.of(
            "FID_COND_MRKT_DIV_CODE", "UN", "FID_INPUT_ISCD", code, "FID_PERIOD_DIV_CODE", "D",
            "FID_ORG_ADJ_PRC", "0", "FID_INPUT_DATE_1", end.minusDays(180).format(DAY),
            "FID_INPUT_DATE_2", end.format(DAY)), deadline);
        if (!"AVAILABLE".equals(response.status()) || response.fetchedAt() == null
            || !code.equals(response.body().path("output1").path("stck_shrn_iscd").asText())) return null;
        var rows = response.body().path("output2");
        if (!rows.isArray() || rows.size() > 100) return null;
        var bars = new ArrayList<Bar>();
        String before = end.plusDays(1).format(DAY);
        for (var row : rows) {
            String date = row.path("stck_bsop_date").asText();
            if (date.isBlank() && row.path("stck_clpr").asText().isBlank()) continue;
            if (!date.matches("[0-9]{8}") || date.compareTo(before) >= 0) return null;
            long open = row.path("stck_oprc").asLong(-1), high = row.path("stck_hgpr").asLong(-1);
            long low = row.path("stck_lwpr").asLong(-1), close = row.path("stck_clpr").asLong(-1);
            long volume = row.path("acml_vol").asLong(-1);
            if (low <= 0 || open < low || close < low || high < open || high < close || volume < 0) return null;
            bars.add(new Bar(date, open, high, low, close, volume));
            before = date;
        }
        return new Page(bars, response.fetchedAt());
    }

    private JsonNode evaluate(Map<String, ?> payload) throws IOException, InterruptedException {
        Path input = Files.createTempFile("formula-un-input-", ".json");
        Path output = null;
        Process process = null;
        try {
            output = Files.createTempFile("formula-un-result-", ".json");
            mapper.writeValue(input.toFile(), payload);
            process = new ProcessBuilder(python.toString(), "-X", "utf8", "-c", program, input.toString(), output.toString())
                .directory(root.toFile()).redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .redirectError(ProcessBuilder.Redirect.DISCARD).start();
            if (!process.waitFor(25, TimeUnit.SECONDS) || process.exitValue() != 0) throw new IOException("Formula evaluation failed");
            return mapper.readTree(output.toFile());
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
            Files.deleteIfExists(input);
            if (output != null) Files.deleteIfExists(output);
        }
    }

    static boolean inSession(ZonedDateTime now) {
        var time = now.toLocalTime();
        return KoreanMarketCalendar.isTradingDay(now.toLocalDate())
            && !time.isBefore(LocalTime.of(9, 5)) && time.isBefore(LocalTime.of(15, 30));
    }

    @PreDestroy
    void stop() { worker.shutdownNow(); }
}
