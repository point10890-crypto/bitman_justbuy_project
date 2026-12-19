package com.bitman.justbuy.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;

import static org.assertj.core.api.Assertions.assertThat;

class FormulaReplayArchiveTest {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final LocalDate DAY = LocalDate.of(2026, 10, 16);
    @TempDir Path root;

    static ObjectNode report() throws IOException {
        return (ObjectNode) JSON.readTree("""
            {"day":"20261016","snapshot_time":"2026-10-16T11:27:00+09:00","through":"20261015",
             "market":"UN","environment":"paper","input_count":32,"rules":{"horizon":20},
             "counts":{"original":2,"selected":1},"rows":[
               {"code":"0123AB","name":"선별종목","selected":true,"passed":true,"common":true,
                "recent":{"all":{"n":25,"wins":16,"rate":64.0,"avg":7.2245},
                          "spaced":{"n":5,"wins":3,"rate":60.0,"avg":3.12}},
                "archive":{"all":{"n":20,"wins":11,"rate":55.0,"avg":3.0}}},
               {"code":"000002","name":"미통과","selected":false}]}
            """);
    }

    private FormulaReplayArchive archive() {
        return new FormulaReplayArchive(JSON, root.toString(), root.resolve("manual").toString());
    }

    private void write(String suffix, ObjectNode report) throws IOException {
        var dir = Files.createDirectories(root.resolve("backtest/reports/eight_selector/" + suffix));
        JSON.writeValue(dir.resolve("result.json").toFile(), report);
    }

    @Test void resolvesOnlyValidSelectedRowsAndCorrectDatedReport() throws Exception {
        write("20261016_20261016_112712_100000", report());
        write("20261016_20261016_115912_100000", report().put("snapshot_time", "2026-10-16T10:00:00+09:00"));
        write("20261017_20261017_112712_100000", report());
        var index = archive();
        var replay = index.find(DAY.plusDays(4), true);
        assertThat(replay.date()).isEqualTo("2026-10-16");
        assertThat(replay.snapshotTime()).isEqualTo("2026-10-16T02:27:00Z");
        assertThat(replay.through()).isEqualTo("2026-10-15");
        assertThat(replay.environment()).isEqualTo("paper");
        assertThat(replay.inputCount()).isEqualTo(32);
        assertThat(replay.rows()).containsExactly(new FormulaReplayArchive.Stock("0123AB","선별종목",25,16,64,7.2245));
        assertThat(index.find(DAY.minusDays(1),true)).isNull();
        assertThat(index.find(DAY.plusDays(1),false)).isNull();
        assertThat(index.find(DAY,false)).isEqualTo(replay);
    }

    @Test void manualReplaysSurviveRestartAndDoNotOverwriteMoreRecentResults() throws Exception {
        var index = archive();
        index.remember(report());
        index.remember(report().put("snapshot_time","2026-10-16T10:00:00+09:00"));
        assertThat(archive().find(DAY,false).snapshotTime()).isEqualTo("2026-10-16T02:27:00Z");
        var zero = report().put("snapshot_time", "2026-10-16T12:27:00+09:00");
        ((ObjectNode)zero.get("counts")).put("selected", 0);
        ((ObjectNode)zero.at("/rows/0")).put("selected", false);
        index.remember(zero);
        assertThat(archive().find(DAY,false).rows()).isEmpty();
    }

    @Test void incorrectSourceCountOrPerformanceCannotAppearAsHistory() throws Exception {
        write("20261016_20261016_112712_100001", report().put("market","J"));
        var wrong = report();
        ((ObjectNode)wrong.at("/rows/0/recent/all")).put("wins", 25);
        write("20261016_20261016_112712_100002", wrong);
        var incomplete = report();
        ((ObjectNode)incomplete.get("counts")).put("selected", 2);
        write("20261016_20261016_112712_100003", incomplete);
        write("20261016_20261016_112712_100004",report().put("snapshot_time","2026-10-15T15:00:00+09:00"));
        var failed = report();
        ((ObjectNode)failed.at("/rows/0/recent/spaced")).put("avg", 2.99);
        write("20261016_20261016_112712_100005", failed);
        assertThat(archive().find(DAY,true)).isNull();
    }
}
