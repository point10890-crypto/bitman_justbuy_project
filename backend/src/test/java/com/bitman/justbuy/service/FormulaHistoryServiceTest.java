package com.bitman.justbuy.service;

import com.bitman.justbuy.service.FormulaHistoryService.Quote;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;

import java.nio.file.Path;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

import static org.assertj.core.api.Assertions.*;

class FormulaHistoryServiceTest {
    private static final LocalDate DAY = LocalDate.of(2026, 12, 18);
    private static final Instant START = Instant.parse("2026-12-18T00:07:00Z");
    private static final String EIGHT = "eight-signal", RIEMANN = "riemann";
    private final ObjectMapper json = new ObjectMapper();
    @TempDir Path temp;
    private SingleConnectionDataSource source;
    private JdbcTemplate db;
    private FormulaHistoryService history;
    private FormulaReplayArchive archive;

    @BeforeEach void open() {
        source = new SingleConnectionDataSource("jdbc:h2:file:" + temp.resolve("history"), "sa", "", true);
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V20261219_1045__formula_history.sql")).execute(source);
        db = new JdbcTemplate(source);
        archive = new FormulaReplayArchive(json, temp.toString(), temp.resolve("manual").toString());
        history = new FormulaHistoryService(db, new DataSourceTransactionManager(source), archive);
    }

    @AfterEach void close() { source.destroy(); }

    private ObjectNode scan(Instant at, boolean eight, boolean riemann) {
        ObjectNode s = json.createObjectNode().put("day", at.atZone(ZoneId.of("Asia/Seoul")).toLocalDate()
            .format(DateTimeFormatter.BASIC_ISO_DATE)).put("snapshot_time", at.toString())
            .put("oldest_observed_at", at.minusSeconds(45).toString()).put("market", "UN").put("environment", "real")
            .put("input_count", 421).put("archive_missing", 0);
        var rows = s.putArray("rows");
        s.putObject("counts").put("selected", eight ? 1 : 0);
        if (eight) {
            var row = rows.addObject().put("code", "000001").put("selected", true)
                .put("observed_at", at.minusSeconds(45).toString());
            var recent = row.putObject("recent");
            recent.putObject("all").put("n", 30).put("wins", 18).put("rate", 60).put("avg", 4);
            recent.putObject("spaced").put("n", 6);
        }
        var verified = s.putObject("riemann").put("checked", 421).put("missing", 0).putArray("rows");
        if (riemann) verified.addObject().put("code", "000001").put("passed", true).put("close", 10100)
            .put("observed_at", at.minusSeconds(4).toString()).put("pbr", 1.3).put("strength", 128.3).put("credit_ratio", 2);
        return s;
    }

    private Map<String, Quote> quotes(Instant at, long price) {
        var prices = new HashMap<String, Quote>();
        for (int i=1; i<=421; i++) prices.put("%06d".formatted(i), new Quote("종목" + i, at.minusSeconds(45), price));
        return prices;
    }

    @Test void firstPriceIsStrategySpecificAndSurvivesExitReplayAndRestart() throws Exception {
        var first = scan(START, true, true);
        history.capture(DAY, first, quotes(START, 10000));
        history.capture(DAY, first, quotes(START, 9900));
        var initial = history.read(EIGHT, DAY, DAY, false);
        assertThat(initial.status()).isEqualTo("RECORDED");
        assertThat(initial.scans()).isOne();
        assertThat(initial.rows()).singleElement().satisfies(row -> {
            assertThat(row.firstPrice()).isEqualTo(10000);
            assertThat(row.observedAt()).isEqualTo(START.minusSeconds(45).toString());
            assertThat(row.returnPct()).isNull();
            assertThat(row.price()).isNull();
            assertThat(row.evidence()).contains("30건 중 18승");
        });
        Instant next = START.plusSeconds(120), last = next.plusSeconds(120);
        history.capture(DAY, scan(next, true, false), quotes(next, 10100));
        history.capture(DAY, scan(last, false, false), quotes(last, 10050));
        history.capture(DAY, first, quotes(START, 9000));
        close();
        open();
        var weekend = DAY.plusDays(2);
        var saved = history.read(EIGHT, weekend, DAY, false);
        assertThat(saved.scans()).isEqualTo(3);
        assertThat(saved.days()).containsExactly(DAY.toString());
        assertThat(saved.lastScanAt()).isEqualTo(last.toString());
        assertThat(saved.rows()).singleElement().satisfies(row -> {
            assertThat(row.hits()).isEqualTo(2);
            assertThat(row.firstAt()).isEqualTo(START.toString());
            assertThat(row.lastAt()).isEqualTo(next.toString());
            assertThat(row.firstPrice()).isEqualTo(10000);
            assertThat(row.price()).isEqualTo(10050);
            assertThat(row.priceKind()).isEqualTo("LIVE");
            assertThat(row.returnPct()).isEqualByComparingTo("0.50");
        });
        assertThat(history.read(RIEMANN, weekend, DAY, false).rows()).singleElement().satisfies(row -> {
            assertThat(row.firstPrice()).isEqualTo(10100);
            assertThat(row.hits()).isOne();
            assertThat(row.returnPct()).isEqualByComparingTo("-0.50");
            assertThat(row.evidence()).contains("128.3%");
        });
        assertThat(history.needsClosing(DAY)).containsExactly("000001");
    }

    @Test void dailyAndLaterSessionMarksUpdatePastDatesWithoutRebasing() throws Exception {
        history.capture(DAY, scan(START, true, false), quotes(START, 10000));
        history.saveClosing(DAY, START, Map.of("000001", 5L));
        assertThat(history.needsClosing(DAY)).containsExactly("000001");
        var fetched = START.plusSeconds(45000);
        history.saveClosing(DAY, fetched, Map.of("000001", 10500L, "000002", 20000L));
        assertThat(history.needsClosing(DAY)).isEmpty();
        var monday = DAY.plusDays(3);
        assertThat(history.needsClosing(monday)).containsExactly("000001");
        assertThat(history.read(EIGHT, monday, DAY, false).rows()).singleElement().satisfies(row -> {
            assertThat(row.priceKind()).isEqualTo("DAILY");
            assertThat(row.returnPct()).isEqualByComparingTo("5");
        });
        var later = START.plus(Duration.ofDays(3));
        history.capture(monday, scan(later, true, false), quotes(later, 9500));
        history.saveClosing(DAY, fetched, Map.of("000001", 7100L));
        var old = history.read(EIGHT, monday, DAY, false);
        assertThat(old.days()).containsExactly(monday.toString(), DAY.toString());
        assertThat(old.rows().getFirst().returnPct()).isEqualByComparingTo("-5.00");
        assertThat(old.rows().getFirst().priceDay()).isEqualTo(monday.toString());
        assertThat(history.read(EIGHT, monday, monday, false).rows().getFirst().firstPrice()).isEqualTo(9500);
    }

    @Test void overviewShowsOnlyTheMostRecentMatchingStrategyAndKeepsTheDateFilterExact() {
        var monday = DAY.plusDays(3);
        var tuesday = monday.plusDays(1);
        var next = START.plus(Duration.ofDays(3));
        history.capture(DAY, scan(START, true, false), quotes(START, 10000));
        history.capture(monday, scan(next, false, true), quotes(next, 12000));
        var mondayEight = history.read(EIGHT, monday, monday, true);
        assertThat(mondayEight.rows()).isEmpty();
        assertThat(mondayEight.scans()).isOne();
        assertThat(mondayEight.latest().date()).isEqualTo(DAY.toString());
        assertThat(mondayEight.latest().rows().getFirst().firstPrice()).isEqualTo(10000);
        assertThat(history.read(RIEMANN, monday, monday, true).latest()).isNull();
        assertThat(history.read(EIGHT, monday, monday, false).latest()).isNull();
        assertThat(history.read(RIEMANN, tuesday, tuesday, true).latest().date()).isEqualTo(monday.toString());
        assertThat(history.read(EIGHT, tuesday, tuesday, true).latest().date()).isEqualTo(DAY.toString());
    }

    @Test void storedSelectionsNeverCountAsLiveHitsOrLeakIntoRiemannOrOtherDates() throws Exception {
        archive.remember(FormulaReplayArchiveTest.report());
        var day = LocalDate.of(2026, 10, 16);
        var replay = history.read(EIGHT, DAY, day, false);
        assertThat(replay.replay().rows()).hasSize(1);
        assertThat(replay.rows()).isEmpty();
        assertThat(replay.days()).isEmpty();
        assertThat(replay.scans()).isZero();
        assertThat(replay.status()).isEqualTo("NO_RECORD");
        assertThat(history.needsClosing(DAY)).isEmpty();
        assertThat(history.read(RIEMANN, DAY, day, true).replay()).isNull();
        assertThat(history.read(EIGHT, DAY, DAY, false).replay()).isNull();
        assertThat(history.read(EIGHT, DAY, DAY, true).replay()).isEqualTo(replay.replay());
    }

    @Test void absentHolidayPartialAndTrueZeroAreDifferent() {
        assertThat(history.read(EIGHT, DAY, DAY, false).status()).isEqualTo("NO_RECORD");
        assertThat(history.read(EIGHT, DAY.plusDays(1), DAY.plusDays(1), false).status()).isEqualTo("CLOSED");
        var s = scan(START, false, false);
        ((ObjectNode)s.path("riemann")).put("missing", 1);
        history.capture(DAY, s, quotes(START, 7000));
        var empty = history.read(EIGHT, DAY, DAY, false);
        assertThat(empty.status()).isEqualTo("RECORDED");
        assertThat(empty.rows()).isEmpty();
        assertThat(history.read(RIEMANN, DAY, DAY, false).status()).isEqualTo("PARTIAL");
    }

    @Test void rejectsPaperWrongMarketStaleAndMismatchedObservations() {
        var q = quotes(START, 9000);
        for (var s : List.of(scan(START,true,true).put("environment","paper"),
            scan(START,true,true).put("market","J"), scan(START,true,true).put("day","20261217"),
            scan(START,true,true).put("oldest_observed_at", START.minusSeconds(361).toString()))) {
            history.capture(DAY, s, q);
        }
        assertThat(history.read(EIGHT, DAY, DAY, false).scans()).isZero();
        var changed = scan(START,true,true);
        ((ObjectNode)changed.at("/rows/0")).put("observed_at", START.toString());
        ((ObjectNode)changed.at("/riemann/rows/0")).put("passed", false);
        history.capture(DAY,changed,q);
        for (String strategy : List.of(EIGHT, RIEMANN)) {
            var out = history.read(strategy, DAY, DAY, false);
            assertThat(out.status()).isEqualTo("PARTIAL");
            assertThat(out.rows()).isEmpty();
        }
    }

    @Test void failedPublicationRollsBackAndOnlyRetriesMissingWrite() {
        db.execute("ALTER TABLE formula_hits RENAME TO missing_hits");
        assertThatThrownBy(() -> history.capture(DAY, scan(START,true,false), quotes(START, 9000)))
            .isInstanceOf(DataAccessException.class);
        assertThat(db.queryForObject("SELECT COUNT(*) FROM formula_scans",Integer.class)).isZero();
        assertThat(history.read(EIGHT, DAY, DAY, false).status()).isEqualTo("UNAVAILABLE");
        db.execute("ALTER TABLE missing_hits RENAME TO formula_hits");
        history.retryWrites();
        history.retryWrites();
        assertThat(history.read(EIGHT, DAY, DAY, false).rows()).hasSize(1);
    }

    @Test void lastInSessionObservationIsKeptEvenIfEvaluationFinishesAfterClose() {
        var at = Instant.parse("2026-12-18T06:30:10Z");
        history.capture(DAY, scan(at,true,true), quotes(at, 9000));
        assertThat(history.read(EIGHT, DAY, DAY, false).rows()).hasSize(1);
        assertThat(history.read(RIEMANN, DAY, DAY, false).rows()).isEmpty();
        assertThat(history.read(RIEMANN, DAY, DAY, false).status()).isEqualTo("PARTIAL");
        var closed = at.plusSeconds(60);
        history.capture(DAY, scan(closed,true,true), quotes(closed, 10000));
        assertThat(history.read(EIGHT, DAY, DAY, false).scans()).isOne();
    }
}
