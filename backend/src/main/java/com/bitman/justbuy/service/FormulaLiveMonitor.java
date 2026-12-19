package com.bitman.justbuy.service;

import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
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
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

@Service
public class FormulaLiveMonitor {
    private static final Logger log = LoggerFactory.getLogger(FormulaLiveMonitor.class);
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final DateTimeFormatter DAY = DateTimeFormatter.BASIC_ISO_DATE;
    private static final Duration FRESHNESS = Duration.ofMinutes(6);
    private static final Duration RECOVERY_COOLDOWN = Duration.ofMinutes(5);
    private static final int MAX_RETRIES_PER_CYCLE = 12;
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
    private final Deque<Stock> warmRetries = new ArrayDeque<>();
    private final Set<String> pendingRiemann = new LinkedHashSet<>();
    private final Map<String, Observation> observations = new LinkedHashMap<>();
    private final Set<String> attempted = new HashSet<>();
    private final Map<String, String> unavailable = new TreeMap<>();
    private LocalDate session;
    private int warmCursor;
    private int cursor;
    private volatile Published published;
    private FormulaHistoryService history;

    @org.springframework.beans.factory.annotation.Autowired
    void setHistory(FormulaHistoryService history) {
        this.history = history;
    }
    private Instant lastRecovery;
    private volatile Diagnostics diagnostics = new Diagnostics("IDLE", null, null, 0, 0, 0, 0, 0, Map.of());

    private record Stock(String code, String name) {}
    private record Bar(String date, long open, long high, long low, long close, long volume) {}
    private record Page(List<Bar> bars, Instant fetchedAt) {}
    private record Observation(String code, String name,
            @com.fasterxml.jackson.annotation.JsonFormat(shape = com.fasterxml.jackson.annotation.JsonFormat.Shape.STRING)
            Instant observed_at, List<Bar> bars) {}
    private record Published(LocalDate day, int expected, Instant oldest, JsonNode result) {}
    public record Status(String status, int universe, boolean running, JsonNode result) {}
    public record Diagnostics(String phase, String startedAt, String finishedAt, int attempted, int observed,
                              int retried, int recovered, int consecutiveFailures, Map<String, Integer> failures) {}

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

    ZonedDateTime now() {
        return ZonedDateTime.now(KST);
    }

    public Status status() {
        var now = now();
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

    @Scheduled(cron = "0 1/2 8-15 * * MON-FRI", zone = "Asia/Seoul")
    void scheduledScan() {
        enqueue(false);
    }

    public Diagnostics diagnostics() { return diagnostics; }

    /** An external watchdog may request one catch-up attempt, never a parallel scan. */
    public synchronized boolean requestRecovery() {
        Instant at = now().toInstant();
        if (lastRecovery != null && at.isBefore(lastRecovery.plus(RECOVERY_COOLDOWN))) return false;
        if (!enqueue(true)) return false;
        lastRecovery = at;
        return true;
    }

    private boolean enqueue(boolean recovery) {
        var now = now();
        if (!enabled || !(inSession(now) || (!recovery && warming(now))) || !kis.isAvailable()
            || !Files.isRegularFile(python) || !Files.isRegularFile(universeFile) || !running.compareAndSet(false, true)) return false;
        try {
            if (recovery && !"WAITING".equals(status().status())) {
                running.set(false);
                return false;
            }
            worker.execute(() -> {
                try { scan(); }
                catch (IOException | RuntimeException failure) {
                    log.warn("Formula UN scan incomplete ({})", failure.getClass().getSimpleName());
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                } finally {
                    running.set(false);
                }
            });
            return true;
        } catch (RejectedExecutionException stopped) {
            running.set(false);
            return false;
        }
    }

    void scan() throws IOException, InterruptedException {
        var now = now();
        if (!warming(now) && !inSession(now)) return;
        var prior = diagnostics;
        if (!now.toLocalDate().equals(session)) prior = new Diagnostics("IDLE", null, null, 0, 0, 0, 0, 0, Map.of());
        diagnostics = new Diagnostics(warming(now) ? "WARMING" : "SCANNING", now.toInstant().toString(),
            prior.finishedAt(), prior.attempted(), prior.observed(), prior.retried(), prior.recovered(),
            prior.consecutiveFailures(), prior.failures());
        var cycle = new Cycle();
        String phase = "FAILED";
        try {
            phase = runCycle(now, cycle);
        } finally {
            boolean failed = "FAILED".equals(phase) || "NO_DATA".equals(phase);
            if ("FAILED".equals(phase)) cycle.record(cycle.stage);
            boolean warm = warming(now);
            if (!warm) unavailable.values().forEach(cycle::record);
            diagnostics = new Diagnostics(phase, now.toInstant().toString(), now().toInstant().toString(),
                warm ? warmCursor : attempted.size(), warm ? histories.size() : observations.size(),
                cycle.retried.size(), cycle.recovered, failed ? prior.consecutiveFailures() + 1 : 0,
                Map.copyOf(cycle.failures));
            if (failed || !cycle.retried.isEmpty()) log.info("Formula UN cycle {}", diagnostics);
        }
    }

    private String runCycle(ZonedDateTime now, Cycle cycle) throws IOException, InterruptedException {
        LocalDate day = now.toLocalDate();
        if (!day.equals(session)) {
            session = day;
            warmCursor = 0;
            cursor = 0;
            histories.clear();
            warmRetries.clear();
            pendingRiemann.clear();
            observations.clear();
            attempted.clear();
            unavailable.clear();
        }
        LocalDate previous = KoreanMarketCalendar.previousTradingDay(day);
        var universe = universe();
        cycle.stage = "CHART";
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(95);
        if (warming(now)) {
            // Only completed, adjusted UN history. No current prices, attempts or signals
            // are published here. Revalidate overlapping bars on the first live read.
            // Finish the entire first pass before spending a later scheduled slot on
            // failed histories. Dequeue each failure at most once per trading day.
            boolean retry = warmCursor == universe.size();
            int cached = histories.size();
            while (deadline - System.nanoTime() > TimeUnit.SECONDS.toNanos(4) && warming(now())) {
                Stock stock;
                if (retry) {
                    if (warmRetries.isEmpty() || cycle.retried.size() >= MAX_RETRIES_PER_CYCLE) break;
                    stock = warmRetries.removeFirst();
                    cycle.retried.add(stock.code()); // Also prevent a second provider retry on this code.
                } else {
                    if (warmCursor == universe.size()) break;
                    stock = universe.get(warmCursor++);
                }
                var page = page(stock.code(), previous, deadline, cycle);
                if (page == null || page.bars().isEmpty() || !previous.format(DAY).equals(page.bars().getFirst().date())
                        || history(stock.code(), page.bars(), deadline, cycle) == null) {
                    if (!retry) warmRetries.addLast(stock);
                } else if (retry) cycle.recovered++;
            }
            if (warmCursor > histories.size()) cycle.failures.put("WARMUP_HISTORY", warmCursor - histories.size());
            if (cached != histories.size()) log.info("Formula UN history through={} visited={} cached={}", previous, warmCursor, histories.size());
            return "WARMED";
        }
        for (int visited = 0; visited < universe.size()
                && deadline - System.nanoTime() > TimeUnit.SECONDS.toNanos(4)
                && inSession(now()); visited++) {
            var stock = universe.get(cursor);
            cursor = (cursor + 1) % universe.size();
            attempted.add(stock.code());
            unavailable.remove(stock.code());
            var measured = observe(stock, day, previous, deadline, cycle);
            if (measured != null) observations.put(stock.code(), measured);
            else observations.remove(stock.code());
        }
        Instant finish = now().toInstant();
        // Leave enough time for evaluation and the next scheduled publication.
        observations.values().removeIf(row -> {
            if (!row.observed_at().isBefore(finish.minus(FRESHNESS).plusSeconds(165))) return false;
            unavailable.put(row.code(), "STALE");
            return true;
        });
        if (observations.isEmpty()) {
            published = null;
            log.warn("Formula UN no current observations day={} attempted={} failures={}", day, attempted.size(), unavailable);
            return "NO_DATA";
        }
        cycle.stage = "EVALUATOR";
        var result = (ObjectNode) evaluate(Map.of("day", day.format(DAY), "through", previous.format(DAY),
            "finished", finish.toString(), "environment", "real", "rows", observations.values()));
        cycle.stage = "RIEMANN";
        verifyRiemann(result.path("riemann"), day, cycle);
        var oldest = observations.values().stream().map(Observation::observed_at).min(Comparator.naturalOrder()).orElseThrow();
        result.put("oldest_observed_at", oldest.toString()).put("attempted", attempted.size())
            .put("snapshot_time", now().toInstant().toString());
        var riemann = result.path("riemann");
        log.info("Formula UN published day={} snapshot={} oldest={} attempted={} valid={} eight={} archiveMissing={} selected={} riemannChecked={} technical={} missing={} selected={} failures={}",
            day, result.path("snapshot_time").asText(), oldest, attempted.size(), result.path("input_count"), result.path("counts"),
            result.path("archive_missing"), result.path("rows").findValuesAsText("code"), riemann.path("checked"),
            riemann.path("technical"), riemann.path("missing"), riemann.path("rows").findValuesAsText("code"), unavailable);
        if (history != null) {
            var quotes = new HashMap<String, FormulaHistoryService.Quote>();
            observations.forEach((code, row) -> quotes.put(code, new FormulaHistoryService.Quote(
                row.name(), row.observed_at(), row.bars().getLast().close())));
            try {
                history.capture(day, result, quotes);
            } catch (RuntimeException failure) {
                cycle.record("HISTORY_WRITE");
                log.warn("Formula history write failed ({})", failure.getClass().getSimpleName());
            }
        }
        published = new Published(day, universe.size(), oldest, result);
        return "PUBLISHED";
    }

    /** Retry only the failed KIS request. Keep already verified pages, other stocks and
     * the original deadline. KisApiService applies the shared rate limit to both attempts. */
    private final class Cycle {
        private final Set<String> retried = new HashSet<>();
        private final Map<String, Integer> failures = new TreeMap<>();
        private int recovered;
        private String stage = "UNIVERSE";
        private boolean verificationBudgetSpent;

        void record(String reason) { failures.merge(reason, 1, Integer::sum); }

        ObjectNode unverified(String reason) {
            record(reason);
            return null;
        }

        ObjectNode unverified(String reason, KisApiService.ReadOnlySnapshot response) {
            if ("BUDGET_EXCEEDED".equals(response.status())) {
                verificationBudgetSpent = true;
                return unverified("RIEMANN_BUDGET");
            }
            return unverified(reason);
        }

        KisApiService.ReadOnlySnapshot read(String path, String tr, Map<String, String> params, long deadline) {
            var response = fetch(path, tr, params, deadline);
            if ("PROVIDER_ERROR".equals(response.status()) && retried.size() < MAX_RETRIES_PER_CYCLE
                    && !Thread.currentThread().isInterrupted() && KisRestThrottle.remaining(deadline) > TimeUnit.SECONDS.toNanos(4)
                    && (inSession(now()) || warming(now())) && retried.add(params.get("FID_INPUT_ISCD"))) {
                response = fetch(path, tr, params, deadline);
                if ("AVAILABLE".equals(response.status())) recovered++;
            }
            if ("TOKEN_UNAVAILABLE".equals(response.status())) record("TOKEN_UNAVAILABLE");
            return response;
        }

        private KisApiService.ReadOnlySnapshot fetch(String path, String tr, Map<String, String> params, long deadline) {
            try {
                var response = kis.fetchVerifiedReadOnly(path, tr, params, deadline);
                if (response != null && response.body() != null && response.fetchedAt() != null) return response;
            } catch (RuntimeException ignored) {
                // Keep a transport/decoding failure isolated to this read. Never log provider payloads.
            }
            return new KisApiService.ReadOnlySnapshot("PROVIDER_ERROR", now().toInstant(), mapper.createObjectNode());
        }
    }

    private void verifyRiemann(JsonNode value, LocalDate day, Cycle cycle) throws InterruptedException {
        if (!(value instanceof ObjectNode riemann)) return;
        var candidates = riemann.remove("candidates");
        var rows = riemann.putArray("rows");
        if (candidates == null || !candidates.isArray()) return;
        riemann.put("technical", candidates.size());
        var eligible = new LinkedHashSet<String>();
        for (var candidate : candidates) eligible.add(candidate.path("code").asText());
        // Previously unvisited candidates go first only if today's fresh evaluation
        // still qualifies them. Neither prices nor decisions survive across scans.
        pendingRiemann.retainAll(eligible);
        pendingRiemann.addAll(eligible);
        int missing = 0;
        var verified = new HashMap<String, ObjectNode>();
        var recheck = new ArrayList<Observation>();
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        String interruptedCode = null;
        var queue = pendingRiemann.iterator();
        while (queue.hasNext() && !cycle.verificationBudgetSpent
                && KisRestThrottle.remaining(deadline) > TimeUnit.SECONDS.toNanos(4)) {
            String code = queue.next();
            queue.remove();
            var result = verifyCandidate(code, day, deadline, recheck, cycle);
            if (cycle.verificationBudgetSpent) interruptedCode = code;
            if (result == null) missing++;
            else if (result.path("passed").asBoolean()) verified.put(code, result);
        }
        if (!pendingRiemann.isEmpty()) {
            missing += pendingRiemann.size();
            cycle.failures.merge("RIEMANN_BUDGET", pendingRiemann.size(), Integer::sum);
        }
        // A timeout during the final candidate also needs priority on the next scan.
        // Count it only once, after the candidates which have not had a turn at all.
        if (interruptedCode != null) pendingRiemann.add(interruptedCode);
        if (!recheck.isEmpty()) {
            JsonNode updated = mapper.createObjectNode();
            try {
                updated = evaluate(Map.of("recheck", recheck));
            } catch (IOException | RuntimeException failure) {
                cycle.record("TECHNICAL_RECHECK");
                log.warn("Formula UN technical recheck unavailable ({})", failure.getClass().getSimpleName());
            }
            // Preserve the evaluator's display order even when priority rotated.
            for (String code : eligible) {
                var row = verified.get(code);
                if (row == null) continue;
                var latest = updated.path(code);
                if (!latest.path("passed").isBoolean() || !(latest.path("conditions") instanceof ObjectNode checks)) {
                    cycle.record("RIEMANN_RECHECK");
                    missing++;
                } else if (latest.path("passed").asBoolean()) {
                    for (String key : List.of("A", "G", "S", "T")) checks.put(key, true);
                    row.set("conditions", checks);
                    rows.add(row);
                }
            }
        }
        if (missing > 0) cycle.failures.put("RIEMANN_UNVERIFIED", missing);
        riemann.put("missing", missing);
    }

    private ObjectNode verifyCandidate(String code, LocalDate day, long deadline, List<Observation> recheck, Cycle cycle) {
        var original = observations.get(code);
        var now = now();
        if (original == null || !inSession(now) || !day.equals(now.toLocalDate())
            || original.observed_at().isBefore(now.toInstant().minus(FRESHNESS))) return cycle.unverified("RIEMANN_STALE");

        var request = Map.of("FID_COND_MRKT_DIV_CODE", "UN", "FID_INPUT_ISCD", code);
        var quote = cycle.read("/uapi/domestic-stock/v1/quotations/inquire-price", "FHKST01010100", request, deadline);
        if (!"AVAILABLE".equals(quote.status()) || quote.fetchedAt() == null
            || quote.fetchedAt().isBefore(original.observed_at())) return cycle.unverified("RIEMANN_QUOTE", quote);
        var q = quote.body().path("output");
        if (!code.equals(q.path("stck_shrn_iscd").asText())
            || "Y".equals(q.path("temp_stop_yn").asText())) return cycle.unverified("RIEMANN_QUOTE");
        var bar = refreshedBar(original.bars().getLast(), q);
        if (bar == null) return cycle.unverified("RIEMANN_QUOTE");
        long close = bar.close();
        var shares = decimal(q.path("lstn_stcn"));
        var credit = decimal(q.path("whol_loan_rmnd_rate"));
        if (shares == null || shares.signum() <= 0 || credit == null) return cycle.unverified("RIEMANN_QUOTE");
        var cap = shares.multiply(BigDecimal.valueOf(close));
        boolean a = cap.compareTo(BigDecimal.valueOf(500_000_000_000L)) >= 0;
        boolean t = between(credit, 0, 10);
        if (!a || !t) return mapper.createObjectNode().put("passed", false);

        var trades = cycle.read("/uapi/domestic-stock/v1/quotations/inquire-ccnl", "FHKST01010300", request, deadline);
        if (!"AVAILABLE".equals(trades.status())) return cycle.unverified("RIEMANN_TRADE", trades);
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
        if (strength == null) return cycle.unverified("RIEMANN_TRADE");
        if (tradePrice != close) return cycle.unverified("RIEMANN_PRICE_MISMATCH");
        if (!between(strength, 100, 1000)) return mapper.createObjectNode().put("passed", false);

        var annual = cycle.read("/uapi/domestic-stock/v1/finance/financial-ratio", "FHKST66430300",
            Map.of("FID_DIV_CLS_CODE", "0", "FID_COND_MRKT_DIV_CODE", "J", "FID_INPUT_ISCD", code), deadline);
        if (!"AVAILABLE".equals(annual.status())) return cycle.unverified("RIEMANN_BPS", annual);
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
        if (bps == null || bps.signum() == 0) return cycle.unverified("RIEMANN_BPS");
        var pbr = BigDecimal.valueOf(close).divide(bps, MathContext.DECIMAL128);
        if (!between(pbr, -10, 10)) return mapper.createObjectNode().put("passed", false);

        var bars = new ArrayList<>(original.bars());
        bars.set(bars.size() - 1, bar);
        recheck.add(new Observation(code, original.name(), quote.fetchedAt(), bars));
        return mapper.createObjectNode().put("code", code).put("name", original.name()).put("close", close)
            .put("observed_at", quote.fetchedAt().toString())
            .put("passed", true).put("market_cap", cap).put("strength", strength)
            .put("pbr", pbr).put("fiscal_period", period).put("credit_ratio", credit)
            .put("trade_time", day.atTime(tradeTime).atZone(KST).toInstant().toString());
    }

    private static Bar refreshedBar(Bar prior, JsonNode quote) {
        long open = quote.path("stck_oprc").asLong(), high = quote.path("stck_hgpr").asLong();
        long low = quote.path("stck_lwpr").asLong(), close = quote.path("stck_prpr").asLong();
        long volume = quote.path("acml_vol").asLong();
        if (open != prior.open() || low <= 0 || low > prior.low() || high < prior.high()
            || close < low || close > high || volume < prior.volume()) return null;
        return new Bar(prior.date(), open, high, low, close, volume);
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

    private Observation observe(Stock stock, LocalDate day, LocalDate previous, long deadline, Cycle cycle) {
        Page page = page(stock.code(), day, deadline, cycle);
        if (page == null || page.bars().size() < 2) return missing(stock, "CHART");
        Bar forming = page.bars().getFirst();
        var recent = page.bars().subList(1, page.bars().size());
        if (!forming.date().equals(day.format(DAY)) || forming.volume() == 0
            || !recent.getFirst().date().equals(previous.format(DAY))) return missing(stock, "NO_SESSION_BAR");
        var history = history(stock.code(), recent, deadline, cycle);
        if (history == null) return missing(stock, "HISTORY");
        var ordered = new ArrayList<>(history.reversed());
        ordered.add(forming);
        return new Observation(stock.code(), stock.name(), page.fetchedAt(), ordered);
    }

    private Observation missing(Stock stock, String reason) {
        unavailable.put(stock.code(), reason);
        return null;
    }

    private List<Bar> history(String code, List<Bar> recent, long deadline, Cycle cycle) {
        var history = histories.get(code);
        if (history == null || history.size() < recent.size() || !history.subList(0, recent.size()).equals(recent)) {
            var bars = new ArrayList<>(recent);
            while (bars.size() < HISTORY) {
                var end = LocalDate.parse(bars.getLast().date(), DAY).minusDays(1);
                var older = page(code, end, deadline, cycle);
                if (older == null) return null;
                if (older.bars().isEmpty()) break;
                bars.addAll(older.bars());
            }
            if (bars.size() < 250) return null;
            history = List.copyOf(bars.subList(0, Math.min(bars.size(), HISTORY)));
            histories.put(code, history);
        }
        return history;
    }

    private Page page(String code, LocalDate end, long deadline, Cycle cycle) {
        var response = cycle.read(CHART, "FHKST03010100", Map.of(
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
            try { LocalDate.parse(date, DAY); }
            catch (DateTimeException invalid) { return null; }
            long open = row.path("stck_oprc").asLong(-1), high = row.path("stck_hgpr").asLong(-1);
            long low = row.path("stck_lwpr").asLong(-1), close = row.path("stck_clpr").asLong(-1);
            long volume = row.path("acml_vol").asLong(-1);
            if (low <= 0 || open < low || close < low || high < open || high < close || volume < 0) return null;
            bars.add(new Bar(date, open, high, low, close, volume));
            before = date;
        }
        return new Page(bars, response.fetchedAt());
    }

    JsonNode evaluate(Map<String, ?> payload) throws IOException, InterruptedException {
        Path input = Files.createTempFile("formula-un-input-", ".json");
        Path output = null;
        Process process = null;
        try {
            output = Files.createTempFile("formula-un-result-", ".json");
            mapper.writeValue(input.toFile(), payload);
            // Windows can split Python source containing embedded quotes passed via -c.
            // Stdin also preserves the selector's working-directory imports.
            process = new ProcessBuilder(python.toString(), "-B", "-X", "utf8", "-", input.toString(), output.toString())
                .directory(root.toFile()).redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .redirectError(ProcessBuilder.Redirect.DISCARD).start();
            try (var stdin = process.getOutputStream()) {
                stdin.write(program.getBytes(StandardCharsets.UTF_8));
            }
            if (!process.waitFor(25, TimeUnit.SECONDS)) throw new IOException("Formula evaluation timed out");
            if (process.exitValue() != 0) throw new IOException("Formula evaluator exit " + process.exitValue());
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

    static boolean warming(ZonedDateTime now) {
        var time = now.toLocalTime();
        return KoreanMarketCalendar.isTradingDay(now.toLocalDate())
            && !time.isBefore(LocalTime.of(8, 35)) && time.isBefore(LocalTime.of(9, 3));
    }

    @PreDestroy
    void stop() { worker.shutdownNow(); }
}
