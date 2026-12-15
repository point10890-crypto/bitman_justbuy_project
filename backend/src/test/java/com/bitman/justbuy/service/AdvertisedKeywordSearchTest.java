package com.bitman.justbuy.service;

import com.bitman.justbuy.dto.KeywordSearchResponse;
import com.bitman.justbuy.util.KoreanMarketCalendar;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

/** Exercise the actual parser, candidate selection, KIS bar validation, filters and evidence.
 * Only the external quote, flow and daily-page transports are replaced. */
class AdvertisedKeywordSearchTest {
    private int latestVolume = 15000;
    private int reboundOpen = 11000;
    private int omitBar = -1;
    private final Instant now = Instant.now();
    private final ZoneId kst = ZoneId.of("Asia/Seoul");
    private final LocalDate last = KoreanMarketCalendar.previousTradingDay(now.atZone(kst).toLocalDate());
    private final DateTimeFormatter date = DateTimeFormatter.BASIC_ISO_DATE;
    private final ObjectMapper json = new ObjectMapper();
    private final KeywordSearchDataService data = mock(KeywordSearchDataService.class);
    private final KisApiService kis = mock(KisApiService.class);
    private final KeywordSearchQueryParser parser = new KeywordSearchQueryParser();
    private final Clock clock = Clock.fixed(now, kst);
    private final KeywordConditionSearchService search = new KeywordConditionSearchService(parser, data, clock);

    private KeywordSearchDataService.Quote quote(String code, String market, long turnover) {
        return new KeywordSearchDataService.Quote(code, "가상검증" + code, market, BigDecimal.valueOf(10000),
            BigDecimal.ONE, BigDecimal.valueOf(10000), BigDecimal.valueOf(turnover), "Naver Finance", now, now);
    }

    @BeforeEach void setUp() {
        when(data.snapshot()).thenReturn(new KeywordSearchDataService.Snapshot("COMPLETE", List.of(
            quote("123451", "KOSPI", 10_000_000_000L), quote("123452", "KOSDAQ", 11_000_000_000L),
            quote("123453", "KOSPI", 9_999_999_999L)), now, "연습용 가상 시세 3종목", List.of()));
        LocalDate day = KisApiService.latestCompletedInvestorFlowDate(now);
        when(data.flows(anyList(), eq(1), eq(day))).thenReturn(Map.of(
            "123451", new KeywordSearchDataService.Flow("123451", 21, 10, 1, day.toString(), day.toString(), now),
            "123452", new KeywordSearchDataService.Flow("123452", 21, 0, 1, day.toString(), day.toString(), now),
            "123453", new KeywordSearchDataService.Flow("123453", -5, 30, 1, day.toString(), day.toString(), now)));
        when(kis.isAvailable()).thenReturn(true);
        search.configurePatternSearch(new KisKeywordScreeningService(kis, mock(KisSourceGateway.class),
            mock(StockUniverseService.class), clock));
        when(kis.fetchVerifiedReadOnly(anyString(), eq("FHKST03010100"), anyMap(), anyLong())).thenAnswer(call -> {
            Map<String, String> params = call.getArgument(2);
            String code = params.get("FID_INPUT_ISCD");
            var body = json.createObjectNode().put("rt_cd", "0");
            body.putObject("output1").put("stck_shrn_iscd", code);
            var rows = body.putArray("output2");
            LocalDate first = LocalDate.parse(params.get("FID_INPUT_DATE_1"), date);
            LocalDate end = LocalDate.parse(params.get("FID_INPUT_DATE_2"), date);
            assertThat(end).isBefore(now.atZone(kst).toLocalDate());
            LocalDate d = last;
            for (int i = 0; !d.isBefore(first); i++, d = KoreanMarketCalendar.previousTradingDay(d)) {
                if (d.isAfter(end) || i == omitBar) continue;
                // 1 crosses with higher volume, 2 crosses on flat volume, 3 was already above its MA.
                int close = switch(code) {
                    case "123451" -> i == 4 ? 11000 : i == 1 ? 9950 : i == 0 ? 11300 : 10000;
                    case "123452" -> i == 1 ? 9900 : 10000;
                    default -> i == 6 ? 9800 : 10000;
                };
                int volume = i == 0 && !"123452".equals(code) ? latestVolume : 10000;
                int open = i == 0 && "123451".equals(code) ? reboundOpen : close;
                rows.addObject().put("stck_bsop_date", date.format(d)).put("stck_oprc", open)
                    .put("stck_clpr", close).put("stck_hgpr", Math.max(open, close))
                    .put("stck_lwpr", Math.min(open, close)).put("acml_vol", volume);
            }
            return new KisApiService.ReadOnlySnapshot("AVAILABLE", now, body);
        });
    }

    @ParameterizedTest
    @CsvSource(delimiter='|', value={
        "외국인과 기관이 동시에 매수하는 종목|2",
        "거래대금 100억 이상인 코스피 종목|1",
        "급등 후 눌림목에서 반등하는 종목|1",
        "눌림목 뒤 반등 양봉 패턴|1",
        "최근 52주 신고가를 기록한 종목|1",
        "20일선 돌파하면서 거래량이 증가한 종목|2",
        "20일선 돌파, 거래량 1.5배 이상 5개|2"
    })
    void matchesOnlyTheFullyQualifiedCandidate(String query, int requiredEvidence) {
        var spec = parser.parse(query);
        assertThat(spec.unsupportedTerms()).as(query).isEmpty();
        assertThat(spec.nameContains()).as(query).isNull();
        var result = search.search(query);
        assertThat(result.matches()).as(query + " " + result.warnings()).extracting(KeywordSearchResponse.Match::code)
            .containsExactly("123451");
        assertThat(result.matches().getFirst().evidence()).hasSize(requiredEvidence);
        if (query.startsWith("20일선")) {
            assertThat(result.verificationMode()).isEqualTo("KIS_RULES");
            assertThat(result.matches().getFirst().evidence()).allSatisfy(e -> {
                assertThat(e.observedAt()).isEqualTo(last.toString());
                assertThat(e.observedValue()).isNotBlank();
            });
        }
    }

    @Test void anIncreaseDoesNotImplyAMultiple() {
        latestVolume = 14999;
        assertThat(search.search("20일선 돌파, 거래량 1.5배 이상 5개").matches()).isEmpty();
        assertThat(search.search("20일선을 돌파하고 전일 대비 거래량이 증가한 종목").matches())
            .extracting(KeywordSearchResponse.Match::code).containsExactly("123451");
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(ints = {11300, 11400})
    void aGapUpAloneDoesNotPassTheKeywordScreen(int open) {
        reboundOpen = open;  // 전일 종가 9950원, 반등일 종가 11300원
        assertThat(search.search("급등 후 눌림목 반등 종목").matches()).isEmpty();
        assertThat(search.search("눌림목 뒤 반등 양봉 패턴").matches()).isEmpty();
    }

    @Test void missingOldestSessionCannotEstablishAPreviousMovingAverage() {
        omitBar = 20;
        var result = search.search("20일선 돌파하면서 거래량이 증가한 종목");
        assertThat(result.matches()).isEmpty();
        assertThat(result.outcome()).isEqualTo("UNAVAILABLE");
    }

    @Test void aggregateIsNotEvidenceOfSameDayBuying() {
        LocalDate day = KisApiService.latestCompletedInvestorFlowDate(now);
        when(data.flows(anyList(), eq(1), eq(day))).thenReturn(Map.of(
            "123451", new KeywordSearchDataService.Flow("123451", 21, 10, 1,
                KoreanMarketCalendar.previousTradingDay(day).toString(), day.toString(), now)));
        assertThat(search.search("외국인과 기관이 동시에 매수하는 종목").matches()).isEmpty();
        assertThat(parser.parse("외국인 기관 쌍끌이 매수 종목").flowDays()).isEqualTo(3);
    }

    @Test void neverSilentlyShortenAMovingAverageOrIgnoreNegation() {
        assertThat(parser.parse("120일선 돌파 거래량 증가 종목").filters())
            .noneMatch(f -> f.field().equals("MA20_CROSS"));
        assertThat(search.search("20일선 돌파하지 않은 종목").matches()).isEmpty();
        assertThat(search.search("최근 52주 신고가를 기록하지 않은 종목").matches()).isEmpty();
    }

    @Test void noFallbackWhenBarsAreNotAvailable() {
        when(kis.isAvailable()).thenReturn(false);
        var result = search.search("20일선 돌파하면서 거래량이 증가한 종목");
        assertThat(result.matches()).isEmpty();
        assertThat(result.outcome()).isEqualTo("UNAVAILABLE");
    }
}
