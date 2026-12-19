package com.bitman.justbuy.controller;

import org.junit.jupiter.api.Test;
import java.time.LocalDate;

import static com.bitman.justbuy.controller.FormulaHistoryController.select;
import static org.assertj.core.api.Assertions.*;

class FormulaHistoryControllerTest {
    @Test
    void holidaysAndWeekendsShowThePreviousSessionUnlessTodayWasExplicit() {
        var monday = LocalDate.of(2026, 12, 28);
        var thursday = monday.minusDays(4);
        assertThat(select(monday, null)).isEqualTo(monday);
        assertThat(select(monday, "previous")).isEqualTo(thursday);
        for (int i = 1; i <= 3; i++) {
            var day = monday.minusDays(i);
            assertThat(select(day, null)).isEqualTo(thursday);
            assertThat(select(day, "today")).isEqualTo(day);
            assertThat(select(day, "previous")).isEqualTo(thursday);
            assertThat(select(day, "2026-12-17")).isEqualTo("2026-12-17");
        }
        for (String invalid : new String[]{"", "2026-02-29", "2026-12-29", "yesterday", "../", "0000-01-01"}) {
            assertThatThrownBy(() -> select(monday, invalid)).isInstanceOf(ApiException.class);
        }
    }
}
