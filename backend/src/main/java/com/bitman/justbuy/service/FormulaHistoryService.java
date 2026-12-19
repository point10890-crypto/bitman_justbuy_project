package com.bitman.justbuy.service;

import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.JsonNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.*;
import java.util.*;

@Service
public class FormulaHistoryService {
    private static final Logger log = LoggerFactory.getLogger(FormulaHistoryService.class);
    private final JdbcTemplate db;
    private final TransactionTemplate write;
    private final FormulaReplayArchive archive;
    private final Queue<FormulaHistorySnapshot> pending = new ArrayDeque<>();
    private final Set<LocalDate> incomplete = new HashSet<>();

    public FormulaHistoryService(JdbcTemplate db, PlatformTransactionManager transactions, FormulaReplayArchive archive) {
        this.db = db;
        this.archive = archive;
        write = new TransactionTemplate(transactions);
    }

    record Quote(String name, Instant observedAt, long price) {}
    public record Row(String code, String name, String firstAt, String lastAt, String observedAt,
                      long firstPrice, int hits, Long price, String priceAt, String priceDay,
                      String priceKind, BigDecimal returnPct, String evidence) {}
    public record Prior(String date, List<Row> rows) {}
    public record History(String strategy, String today, String previousTradingDay, String date,
                          boolean marketDay, String status, List<String> days, int scans,
                          String lastScanAt, List<Row> rows, Prior latest, FormulaReplayArchive.Replay replay) {}

    /** One writer for both strategies. Retain only small quotes, never the 750-bar inputs, on transient DB failure. */
    synchronized void capture(LocalDate day, JsonNode result, Map<String, Quote> charts) {
        var scan = FormulaHistorySnapshot.from(day, result, charts);
        if (scan == null) return;
        if (pending.size() >= 200) incomplete.add(pending.remove().day());
        pending.add(scan);
        flush();
    }

    @Scheduled(fixedDelay = 30_000)
    synchronized void retryWrites() {
        if (pending.isEmpty()) return;
        try { flush(); }
        catch (RuntimeException e) { log.warn("Formula history pending writes: {}", pending.size()); }
    }

    private void flush() {
        while (!pending.isEmpty()) {
            var scan = pending.element();
            write.executeWithoutResult(tx -> store(scan));
            pending.remove();
        }
    }

    private void store(FormulaHistorySnapshot scan) {
        if (Boolean.TRUE.equals(db.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM formula_scans WHERE trade_day = ? AND snapshot_ms >= ?)
                """, Boolean.class, scan.day(), scan.at()))) return;
        db.update("INSERT INTO formula_scans (trade_day,snapshot_ms,eight_partial,riemann_partial) VALUES (?,?,?,?)",
            scan.day(), scan.at(), scan.eightPartial(), scan.riemannPartial());
        var tracked = new HashSet<>(db.queryForList("SELECT code FROM formula_marks", String.class));
        for (var hit : scan.hits()) {
            var q = hit.quote();
            db.update("""
                INSERT INTO formula_hits (trade_day,strategy,code,snapshot_ms,stock_name,observed_ms,detected_price,evidence)
                VALUES (?,?,?,?,?,?,?,?)
                """, scan.day(), hit.strategy(), hit.code(), scan.at(), q.name(), q.observedAt().toEpochMilli(),
                q.price(), hit.evidence());
            if (tracked.add(hit.code())) {
                db.update("""
                    INSERT INTO formula_marks (code,first_day,price_day,price_ms,price,kind) VALUES (?,?,?,?,?,'LIVE')
                    """, hit.code(), scan.day(), scan.day(), q.observedAt().toEpochMilli(), q.price());
            }
        }
        // Keep tracking past selections even after the symbol leaves both live cards.
        var updates = new ArrayList<Object[]>();
        for (String code : tracked) {
            var q = scan.quotes().get(code);
            if (q != null) updates.add(new Object[]{scan.day(), q.observedAt().toEpochMilli(), q.price(), code,
                scan.day(), scan.day(), q.observedAt().toEpochMilli()});
        }
        if (!updates.isEmpty()) db.batchUpdate("""
            UPDATE formula_marks SET price_day=?, price_ms=?, price=?, kind='LIVE' WHERE code=?
            AND (price_day < ? OR (price_day = ? AND kind='LIVE' AND price_ms < ?))
            """, updates);
    }

    public synchronized Set<String> needsClosing(LocalDate target) throws IOException {
        return new TreeSet<>(db.queryForList("""
            SELECT code FROM formula_marks WHERE first_day <= ?
            AND (price_day < ? OR (price_day = ? AND kind='LIVE'))
            """, String.class, target, target, target));
    }

    public synchronized void saveClosing(LocalDate target, Instant fetchedAt, Map<String,Long> closes) throws IOException {
        if (!target.equals(FormulaHistoryClosing.target(fetchedAt.atZone(ZoneId.of("Asia/Seoul"))))) return;
        var updates = new ArrayList<Object[]>();
        closes.forEach((code, price) -> {
            if (price != null && price > 0) updates.add(new Object[]{
                target, fetchedAt.toEpochMilli(), price, code, target, target, target});
        });
        if (!updates.isEmpty()) write.executeWithoutResult(tx -> db.batchUpdate("""
            UPDATE formula_marks SET price_day=?, price_ms=?, price=?, kind='DAILY'
            WHERE code=? AND first_day <= ? AND (price_day < ? OR (price_day = ? AND kind='LIVE'))
            """, updates));
    }

    public History read(String strategy, LocalDate today, LocalDate day, boolean overview) {
        var replay = "eight-signal".equals(strategy) ? archive.find(day, overview) : null;
        return readHistory(strategy, today, day, overview, replay);
    }

    private synchronized History readHistory(String strategy, LocalDate today, LocalDate day, boolean overview,
                                             FormulaReplayArchive.Replay replay) {
        boolean open = KoreanMarketCalendar.isTradingDay(day);
        String previous = KoreanMarketCalendar.previousTradingDay(today).toString();
        try {
            var days = db.queryForList("SELECT DISTINCT trade_day FROM formula_scans ORDER BY trade_day DESC",
                LocalDate.class).stream().map(LocalDate::toString).toList();
            var scans = db.queryForObject("""
                SELECT COUNT(*) AS n, MAX(snapshot_ms) AS last_ms,
                    MAX(CASE WHEN eight_partial THEN 1 ELSE 0 END) AS eight,
                    MAX(CASE WHEN riemann_partial THEN 1 ELSE 0 END) AS riemann
                FROM formula_scans WHERE trade_day = ?
                """, (rs, i) -> new Summary(rs.getInt("n"), rs.getLong("last_ms"),
                    rs.getInt("riemann".equals(strategy) ? "riemann" : "eight") > 0), day);
            boolean missing = incomplete.contains(day) || pending.stream().anyMatch(s -> s.day().equals(day));
            String state;
            if (scans.count() == 0) state = missing ? "UNAVAILABLE" : open ? "NO_RECORD" : "CLOSED";
            else state = missing || scans.partial() ? "PARTIAL" : "RECORDED";
            var rows = rows(strategy, day);
            Prior latest = null;
            if (overview && rows.isEmpty()) {
                LocalDate previousHit = db.queryForObject("""
                    SELECT MAX(trade_day) FROM formula_hits WHERE strategy=? AND trade_day < ?
                    """, LocalDate.class, strategy, day);
                if (previousHit != null) latest = new Prior(previousHit.toString(), rows(strategy, previousHit));
            }
            return new History(strategy, today.toString(), previous, day.toString(), open, state, days, scans.count(),
                scans.count() == 0 ? null : time(scans.last()), rows, latest, replay);
        } catch (RuntimeException failure) {
            log.warn("Formula history read unavailable ({})", failure.getClass().getSimpleName());
            return new History(strategy, today.toString(), previous, day.toString(), open, "UNAVAILABLE",
                List.of(), 0, null, List.of(), null, replay);
        }
    }

    private List<Row> rows(String strategy, LocalDate day) {
        return db.query("""
                SELECT h.*, t.last_ms, t.hits, m.price, m.price_ms, m.price_day, m.kind
                FROM (SELECT code, MIN(snapshot_ms) AS first_ms, MAX(snapshot_ms) AS last_ms, COUNT(*) AS hits
                      FROM formula_hits WHERE trade_day=? AND strategy=? GROUP BY code) t
                JOIN formula_hits h ON h.trade_day=? AND h.strategy=? AND h.code=t.code AND h.snapshot_ms=t.first_ms
                JOIN formula_marks m ON m.code=h.code
                ORDER BY h.snapshot_ms DESC, h.code
                """, this::row, day, strategy, day, strategy);
    }

    private record Summary(int count, long last, boolean partial) {}

    private static String time(long ms) { return Instant.ofEpochMilli(ms).toString(); }

    private Row row(ResultSet rs, int i) throws SQLException {
        long first = rs.getLong("detected_price"), price = rs.getLong("price");
        long at = rs.getLong("snapshot_ms"), mark = rs.getLong("price_ms");
        boolean newer = mark > at;
        BigDecimal change = newer ? BigDecimal.valueOf(price - first).movePointRight(2)
            .divide(BigDecimal.valueOf(first), 2, RoundingMode.HALF_UP) : null;
        return new Row(rs.getString("code"), rs.getString("stock_name"), time(at), time(rs.getLong("last_ms")),
            time(rs.getLong("observed_ms")), first, rs.getInt("hits"), newer ? price : null, newer ? time(mark) : null,
            newer ? rs.getString("price_day") : null, newer ? rs.getString("kind") : null, change, rs.getString("evidence"));
    }
}
