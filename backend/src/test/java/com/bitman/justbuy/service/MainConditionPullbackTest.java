package com.bitman.justbuy.service;

import com.bitman.justbuy.condition.run.ConditionRunService;
import com.bitman.justbuy.controller.ConditionController;
import com.bitman.justbuy.controller.SubscriptionAccessGuard;
import com.bitman.justbuy.dto.condition.ConditionCheck;
import com.bitman.justbuy.dto.condition.ConditionSection;
import com.bitman.justbuy.dto.condition.ConditionSectionResponse;
import com.bitman.justbuy.dto.condition.ConditionSignalDto;
import com.bitman.justbuy.dto.condition.MainConditionResponse;
import com.bitman.justbuy.entity.User;
import com.bitman.justbuy.repository.UserRepository;
import com.bitman.justbuy.security.JwtAuthenticationFilter;
import com.bitman.justbuy.security.SecurityConfig;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(ConditionController.class)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, SubscriptionAccessGuard.class, MainConditionService.class})
class MainConditionPullbackTest {
    private static final String SESSION = "2026-12-14";
    private static final String DETAIL = "/api/conditions/pullback";

    @Autowired MockMvc mvc;
    @Autowired MainConditionService main;
    @MockitoBean UserRepository users;
    @MockitoBean JwtService jwtService;
    @MockitoBean SubscriptionService subscriptions;
    @MockitoBean ConditionSearchPipeline pipeline;
    @MockitoBean ConditionLiquidityService liquidity;
    @MockitoBean PullbackReboundScanner scanner;

    private RequestPostProcessor member(MemberTier tier) {
        UUID id = UUID.randomUUID();
        var user = new User("member@test.local", "member", "hash");
        when(users.findById(id)).thenReturn(Optional.of(user));
        when(subscriptions.tierOf(user)).thenReturn(tier);
        when(subscriptions.isActivePro(user)).thenReturn(tier == MemberTier.ACTIVE);
        return authentication(new UsernamePasswordAuthenticationToken(id, null, List.of(new SimpleGrantedAuthority("ROLE_USER"))));
    }

    private static ConditionSectionResponse snapshot(String status, List<ConditionSignalDto> signals) {
        return new ConditionSectionResponse("pullback", "pullback", "눌림목 반등", "PULLBACK_REBOUND",
            DETAIL, SESSION, status, signals);
    }

    private static ConditionSignalDto row(String capturedAt) {
        return new ConditionSignalDto("pullback", "PULLBACK_REBOUND", 1, "검증기업", "123456",
            "42,780", "-", "-", "-", "-", "일봉 확인", 87, 0, 87, "검증기업 일봉",
            List.of("종가 42,780"), List.of("검증기업의 최근 변동"), "검증기업 저점 41,900 이탈", capturedAt,
            List.of(new ConditionCheck("technical.0", "technical", "완료 일봉", "PASS", "42,780", "KIS", SESSION),
                new ConditionCheck("technical.3", "technical", "반등일 양봉 · 종가 > 시가", "PASS",
                    "시가 42,100원 → 종가 42,780원", "KIS", SESSION)));
    }

    @Test
    void memberSeesDailySnapshotAndItsDateWithoutRealtimeAlertsOrIntradayPerformance() throws Exception {
        when(scanner.latest()).thenReturn(snapshot("PULLBACK_DAILY", List.of(row(SESSION))));
        var active = member(MemberTier.ACTIVE);
        mvc.perform(get("/api/main").with(active))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.preview").value(false))
            .andExpect(jsonPath("$.sections.pullback.title").value("눌림목 반등"))
            .andExpect(jsonPath("$.sections.pullback.mode").value("PULLBACK_REBOUND"))
            .andExpect(jsonPath("$.sections.pullback.endpoint").value(DETAIL))
            .andExpect(jsonPath("$.sections.pullback.signals[0].stockName").value("검증기업"))
            .andExpect(jsonPath("$.sections.pullback.signals[0].conditionChecks[1].id").value("technical.3"))
            .andExpect(jsonPath("$.sections.alerts.signals").isEmpty())
            .andExpect(jsonPath("$.trackRecord.totalSignals").value(0));
        mvc.perform(get(DETAIL).with(active))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.sourceStatus").value("PULLBACK_DAILY"))
            .andExpect(jsonPath("$.asOf").value(SESSION))
            .andExpect(jsonPath("$.signals[0].capturedAt").value(SESSION))
            .andExpect(jsonPath("$.signals[0].conditionChecks[0].observedValue").value("42,780"))
            .andExpect(jsonPath("$.signals[0].conditionChecks[1].observedValue").value("시가 42,100원 → 종가 42,780원"))
            .andExpect(jsonPath("$.signals[0].maxReturnPct").value("-"));
        mvc.perform(get(DETAIL + "/capture-times").with(active))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.asOf").value(SESSION))
            .andExpect(jsonPath("$.sourceStatus").value("PULLBACK_DAILY"))
            .andExpect(jsonPath("$.captures[0].capturedAt").value(SESSION))
            .andExpect(jsonPath("$.captures[0].capturedTime").value(""));
        mvc.perform(get("/api/conditions/capture-times").with(active))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.totalCount").value(1))
            .andExpect(jsonPath("$.captures[0].section").value("pullback"))
            .andExpect(jsonPath("$.captures[0].capturedAt").value(SESSION))
            .andExpect(jsonPath("$.captures[0].capturedTime").value(""));
        assertThat(main.getSection("alerts").signals()).isEmpty();
    }

    @Test
    void previewDropsIdentifiersAndEvidenceEvenFromFreeTextAndPreservesTheSession() throws Exception {
        when(scanner.latest()).thenReturn(snapshot("PULLBACK_PARTIAL", List.of(row(SESSION))));
        var body = mvc.perform(get("/api/main").with(member(MemberTier.NONE)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.preview").value(true))
            .andExpect(jsonPath("$.sections.pullback.sourceStatus").value("PULLBACK_PARTIAL"))
            .andExpect(jsonPath("$.sections.pullback.signals[0].rank").value(1))
            .andExpect(jsonPath("$.sections.pullback.signals[0].stockCode").value(""))
            .andExpect(jsonPath("$.sections.pullback.signals[0].capturedAt").value(SESSION))
            .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(body).doesNotContain("검증기업", "123456", "42,780", "41,900", "42,100");
    }

    @Test
    void paidEndpointsCheckAuthenticationAndSubscriptionBeforeReadingTheSnapshot() throws Exception {
        var free = member(MemberTier.NONE);
        for (String path : List.of(DETAIL, DETAIL + "/capture-times", "/api/conditions/capture-times")) {
            mvc.perform(get(path)).andExpect(status().isUnauthorized());
            mvc.perform(get(path).with(free)).andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("SUBSCRIPTION_REQUIRED"));
        }
        verifyNoInteractions(scanner);
    }

    @ParameterizedTest
    @ValueSource(strings = {"PULLBACK_PARTIAL", "PULLBACK_EMPTY", "PULLBACK_WAITING", "DATA_UNAVAILABLE"})
    void snapshotIsNeverReplacedWithAiOrRefilteredUsingLivePrices(String status) {
        var result = snapshot(status, "PULLBACK_PARTIAL".equals(status) ? List.of(row(null)) : List.of());
        when(scanner.latest()).thenReturn(result);
        var captures = mock(ConditionCaptureStore.class);
        var runs = mock(ConditionRunService.class);
        var engine = mock(ConditionEngineSectionService.class);
        var service = new MainConditionService(pipeline);
        service.configureLiquidity(liquidity);
        service.configureCaptures(captures);
        service.configureConditionRuns(runs);
        service.configureEngineSections(engine);
        service.configurePullbackScanner(scanner);

        assertThat(service.getSection("pullback")).isSameAs(result);
        var times = service.getCaptureTimes("pullback");
        assertThat(times.sourceStatus()).isEqualTo(status);
        assertThat(times.captures()).isEmpty();
        verifyNoInteractions(pipeline, liquidity, captures, runs, engine);
    }

    @Test
    void missingOrFailedScannerLeavesAnUnavailableCardWithoutInventingADataDate() {
        var unavailable = new MainConditionService(pipeline).getSection("pullback");
        assertThat(unavailable.sourceStatus()).isEqualTo("DATA_UNAVAILABLE");
        assertThat(unavailable.asOf()).isNull();
        assertThat(unavailable.signals()).isEmpty();
        when(scanner.latest()).thenReturn(null).thenThrow(new IllegalStateException("snapshot unavailable"));
        assertThat(main.getSection(ConditionSection.PULLBACK)).isEqualTo(unavailable);
        assertThat(main.getCaptureTimes("pullback").asOf()).isNull();
        verifyNoInteractions(pipeline, liquidity);
        assertThat(main.getMain().sections().pullback()).isEqualTo(unavailable);
    }

    @Test
    void oldSectionsConstructorKeepsExistingSectionsInPlace() {
        var swing = ConditionSection.SWING.unavailable();
        var leaders = ConditionSection.LEADERS.unavailable();
        var old = new MainConditionResponse.Sections(null, swing, leaders, null, null, null);
        assertThat(old.swing()).isSameAs(swing);
        assertThat(old.leaders()).isSameAs(leaders);
        assertThat(old.pullback()).isEqualTo(ConditionSection.PULLBACK.unavailable());
    }
}
