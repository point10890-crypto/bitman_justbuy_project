package com.bitman.justbuy.controller;

import com.bitman.justbuy.ai.agent.AiAgent;
import com.bitman.justbuy.condition.run.ConditionRunService;
import com.bitman.justbuy.entity.SubscriptionEvent;
import com.bitman.justbuy.entity.SubscriptionPlan;
import com.bitman.justbuy.repository.UserRepository;
import com.bitman.justbuy.security.JwtAuthenticationFilter;
import com.bitman.justbuy.security.SecurityConfig;
import com.bitman.justbuy.service.AnalysisService;
import com.bitman.justbuy.service.ConditionSearchPipeline;
import com.bitman.justbuy.service.DeepSeekEndpointService;
import com.bitman.justbuy.service.JwtService;
import com.bitman.justbuy.service.KisApiService;
import com.bitman.justbuy.service.RuntimeAiConfigService;
import com.bitman.justbuy.service.SubscriptionService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest({SubscriptionController.class, AdminController.class})
@Import({SecurityConfig.class, JwtAuthenticationFilter.class})
class SubscriptionPlansSecurityTest {
    @Autowired MockMvc mvc;
    @MockitoBean SubscriptionService subscriptionService;
    @MockitoBean JwtService jwtService;
    @MockitoBean UserRepository userRepository;
    @MockitoBean AnalysisService analysisService;
    @MockitoBean ConditionSearchPipeline conditionSearchPipeline;
    @MockitoBean AiAgent agent;
    @MockitoBean KisApiService kisApiService;
    @MockitoBean RuntimeAiConfigService runtimeAiConfigService;
    @MockitoBean DeepSeekEndpointService deepSeekEndpointService;
    @MockitoBean ConditionRunService conditionRunService;

    private static RequestPostProcessor signedIn(UUID id, String role) {
        return authentication(new UsernamePasswordAuthenticationToken(id, null,
            List.of(new SimpleGrantedAuthority("ROLE_" + role))));
    }

    @Test
    void memberCannotReadAdminReceiptsOrHistoryOrDecideRequests() throws Exception {
        UUID member = UUID.randomUUID();
        UUID other = UUID.randomUUID();
        mvc.perform(get("/api/admin/subscriptions/ledger").with(signedIn(member, "USER")))
            .andExpect(status().isForbidden());
        mvc.perform(get("/api/admin/subscriptions/{userId}/history", other).with(signedIn(member, "USER")))
            .andExpect(status().isForbidden());
        for (String action : List.of("approve", "reject")) {
            mvc.perform(post("/api/admin/subscriptions/{userId}/{action}", other, action)
                    .with(signedIn(member, "USER")).contentType(MediaType.APPLICATION_JSON)
                    .content("""
                        {"requestedAt":"2026-12-01T10:00:00","plan":"MONTHLY"}
                        """))
                .andExpect(status().isForbidden());
        }
        verifyNoInteractions(subscriptionService);
    }

    @Test
    void memberHistoryUsesTheAuthenticatedIdEvenWithAnotherIdInTheQuery() throws Exception {
        UUID member = UUID.randomUUID();
        when(subscriptionService.history(member)).thenReturn(List.of(new SubscriptionEvent.History(
            1L, "APPLIED", "MONTHLY", false, null, LocalDateTime.of(2026, 12, 1, 10, 0), null)));

        mvc.perform(get("/api/subscription/history").with(signedIn(member, "USER"))
                .param("userId", UUID.randomUUID().toString()))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
            .andExpect(jsonPath("$[0].eventType").value("APPLIED"));
        verify(subscriptionService).history(member);
        verifyNoMoreInteractions(subscriptionService);
    }

    @Test
    void administratorCanReadTheLedgerAndSelectedMemberHistoryWithoutCaching() throws Exception {
        UUID operator = UUID.randomUUID();
        UUID member = UUID.randomUUID();
        mvc.perform(get("/api/admin/subscriptions/ledger").with(signedIn(operator, "ADMIN")))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"));
        mvc.perform(get("/api/admin/subscriptions/{userId}/history", member).with(signedIn(operator, "ADMIN")))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"));
        verify(subscriptionService).ledger();
        verify(subscriptionService).history(member);
        verifyNoMoreInteractions(subscriptionService);
    }

    @Test
    void administratorCannotApproveOrRejectWithoutTheDisplayedRequestSnapshot() throws Exception {
        for (String action : List.of("approve", "reject")) {
            mvc.perform(post("/api/admin/subscriptions/{userId}/{action}", UUID.randomUUID(), action)
                    .with(signedIn(UUID.randomUUID(), "ADMIN")).contentType(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());
        }
        verifyNoInteractions(subscriptionService);
    }

    @Test
    void administratorDecisionsPassTheTargetPrincipalAndExactRequestSnapshot() throws Exception {
        UUID operator = UUID.randomUUID();
        UUID member = UUID.randomUUID();
        LocalDateTime requestedAt = LocalDateTime.parse("2026-12-01T10:00:00.123456");
        SubscriptionPlan plan = SubscriptionPlan.SIX_MONTHS;
        mvc.perform(post("/api/admin/subscriptions/{userId}/approve", member)
                .with(signedIn(operator, "ADMIN")).contentType(MediaType.APPLICATION_JSON)
                .content("""
                    {"requestedAt":"2026-12-01T10:00:00.123456","plan":"SIX_MONTHS","confirmedKrw":%d}
                    """.formatted(plan.getPrice())))
            .andExpect(status().isOk());
        verify(subscriptionService).approveSubscription(member, operator,
            new SubscriptionService.Decision(requestedAt, plan, plan.getPrice()));

        mvc.perform(post("/api/admin/subscriptions/{userId}/reject", member)
                .with(signedIn(operator, "ADMIN")).contentType(MediaType.APPLICATION_JSON)
                .content("""
                    {"requestedAt":"2026-12-01T10:00:00.123456","plan":"SIX_MONTHS"}
                    """))
            .andExpect(status().isOk());
        verify(subscriptionService).rejectSubscription(member, operator,
            new SubscriptionService.Decision(requestedAt, plan, null));
        verifyNoMoreInteractions(subscriptionService);
    }

    @Test
    void anonymousVisitorCanReadCanonicalPlanCatalog() throws Exception {
        mvc.perform(get("/api/subscription/plans"))
            .andExpect(status().isOk())
            .andExpect(content().json("""
                [{"id":"MONTHLY","label":"1개월","months":1,"price":30000},
                 {"id":"SIX_MONTHS","label":"6개월","months":6,"price":150000}]
                """, true));
    }

    @Test
    void catalogPermissionDoesNotExposeSubscriptionMutations() throws Exception {
        mvc.perform(get("/api/subscription/history")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/admin/subscriptions/ledger")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/subscription/plans")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/subscription/apply")
                .contentType("application/json").content("{\"depositorName\":\"payer\",\"plan\":\"SIX_MONTHS\"}"))
            .andExpect(status().isUnauthorized());
        mvc.perform(get("/api/subscription/plans/private")).andExpect(status().isUnauthorized());
    }
}
