package com.bitman.justbuy.security;

import com.bitman.justbuy.controller.AuthController;
import com.bitman.justbuy.controller.FormulaLiveController;
import com.bitman.justbuy.controller.FormulaHistoryController;
import com.bitman.justbuy.service.FormulaHistoryService;
import com.bitman.justbuy.controller.SubscriptionAccessGuard;
import com.bitman.justbuy.dto.UserDto;
import com.bitman.justbuy.entity.Role;
import com.bitman.justbuy.entity.User;
import com.bitman.justbuy.repository.UserRepository;
import com.bitman.justbuy.service.AuthService;
import com.bitman.justbuy.service.FormulaLiveMonitor;
import com.bitman.justbuy.service.FormulaProbeAccess;
import com.bitman.justbuy.service.JwtService;
import com.bitman.justbuy.service.SubscriptionService;
import io.jsonwebtoken.Claims;
import jakarta.servlet.DispatcherType;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.autoconfigure.web.servlet.MockMvcPrint;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(controllers = {AuthController.class, FormulaLiveController.class, FormulaHistoryController.class},
    properties = "bitman.admin.email=owner@example.invalid")
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, FormulaProbeAccess.class, SubscriptionAccessGuard.class})
class FormulaProbeSecurityTest {
    private static final String ME = "/api/auth/me";
    private static final String BASE = "/api/analysis/formula-agent/";
    private static final String OWNER = "owner@example.invalid";
    @Autowired MockMvc mvc;
    @Autowired FormulaProbeAccess access;
    @MockitoBean AuthService auth;
    @MockitoBean UserRepository users;
    @MockitoBean SubscriptionService subscriptions;
    @MockitoBean FormulaLiveMonitor monitor;
    @MockitoBean FormulaHistoryService history;
    @MockitoBean JwtService jwt;
    private String bearer;
    private User owner;

    @BeforeEach
    void prepare() {
        owner = new User(OWNER, "Private Name", "unused");
        ReflectionTestUtils.setField(owner, "id", UUID.randomUUID());
        owner.setRole(Role.ADMIN);
        when(users.findFirstByEmailIgnoreCaseOrderByCreatedAtAsc(OWNER)).thenReturn(Optional.of(owner));
        when(users.findById(owner.getId())).thenReturn(Optional.of(owner));
        when(subscriptions.isActivePro(owner)).thenReturn(true);
        bearer = "Bearer " + access.issue();
    }

    private MockHttpServletRequestBuilder read(String path) {
        return get(path).servletPath(path).header("Authorization", bearer);
    }

    @Test
    void regularSessionStillUsesTheExistingAccountView() throws Exception {
        var claims = mock(Claims.class);
        when(claims.getSubject()).thenReturn(owner.getId().toString());
        when(jwt.isValid("regular-session")).thenReturn(true);
        when(jwt.parseToken("regular-session")).thenReturn(claims);
        when(auth.getCurrentUser(owner.getId())).thenReturn(UserDto.from(owner));
        mvc.perform(get(ME).header("Authorization", "Bearer regular-session"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.email").value(OWNER))
            .andExpect(jsonPath("$.role").value("ADMIN"));
        verifyNoInteractions(subscriptions, monitor);
    }

    @Test
    void onlySanitizedMeAndTheTwoLiveControllersRunAndCheckPro() throws Exception {
        when(monitor.status()).thenAnswer(call -> {
            var principal = SecurityContextHolder.getContext().getAuthentication();
            assertThat(principal.getPrincipal()).isEqualTo(owner.getId());
            assertThat(principal.getAuthorities()).extracting(Object::toString).containsExactly("ROLE_FORMULA_PROBE");
            return new FormulaLiveMonitor.Status("CLOSED", 421, false, null);
        });
        mvc.perform(read(ME)).andExpect(status().isOk())
            .andExpect(jsonPath("$.role").value("USER")).andExpect(jsonPath("$.subscription").value("PRO"))
            .andExpect(jsonPath("$.email").value("")).andExpect(jsonPath("$.name").value("Formula Probe"))
            .andExpect(jsonPath("$.id").value("00000000-0000-0000-0000-000000000000"));
        for (var strategy : new String[]{"eight-signal", "riemann"}) {
            mvc.perform(read(BASE + strategy)).andExpect(status().isOk()).andExpect(jsonPath("$.universe").value(421));
        }
        verify(subscriptions, times(3)).isActivePro(owner);
        verifyNoInteractions(auth, jwt);
        mvc.perform(get(ME)).andExpect(status().isUnauthorized());
    }

    @Test
    void historyIsScopedToTwoReadOnlyRoutesAndValidatedDates() throws Exception {
        for (String strategy : new String[]{"eight-signal", "riemann"}) {
            String path = BASE + strategy + "/history";
            mvc.perform(get(path)).andExpect(status().isUnauthorized());
            mvc.perform(read(path)).andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store"));
            for (String date : new String[]{"today", "previous", "2026-01-05"}) {
                mvc.perform(read(path).queryParam("date", date)).andExpect(status().isOk());
            }
            mvc.perform(read(path).queryParam("date", "2026-02-30")).andExpect(status().isBadRequest());
            mvc.perform(read(path).queryParam("date", "9999-12-31")).andExpect(status().isBadRequest());
            mvc.perform(read(path).queryParam("date", "today", "previous")).andExpect(status().isUnauthorized());
            mvc.perform(read(path).queryParam("extra", "1")).andExpect(status().isUnauthorized());
            mvc.perform(post(path).servletPath(path).header("Authorization", bearer)).andExpect(status().isUnauthorized());
            verify(history).read(eq(strategy), any(), any(), eq(true));
            verify(history, times(3)).read(eq(strategy), any(), any(), eq(false));
        }
        mvc.perform(read(BASE + "other/history")).andExpect(status().isUnauthorized());
        when(subscriptions.isActivePro(owner)).thenReturn(false);
        mvc.perform(read(BASE + "riemann/history")).andExpect(status().isForbidden());
        verifyNoMoreInteractions(history);
        verifyNoInteractions(auth, jwt, monitor);
    }

    @Test
    void rejectsExtraScopesQueriesMethodsAndForwardsBeforeDatabaseLookup() throws Exception {
        for (String path : new String[]{BASE + "live", BASE + "eight-signal/replay",
                "/api/admin/users", "/api/main", "/api/auth/me/profile", "/api/health"}) {
            mvc.perform(read(path)).andExpect(status().isUnauthorized());
        }
        // MockMvc rejects trailing slashes on the servlet mapping, but permits them in the request URI.
        mvc.perform(get(BASE + "riemann/").servletPath(BASE + "riemann").header("Authorization", bearer))
            .andExpect(status().isUnauthorized());
        mvc.perform(read(ME).queryParam("extra", "1")).andExpect(status().isUnauthorized());
        mvc.perform(post(ME).servletPath(ME).header("Authorization", bearer)).andExpect(status().isUnauthorized());
        mvc.perform(read(ME).with(request -> {
            request.setDispatcherType(DispatcherType.FORWARD);
            return request;
        })).andExpect(status().isUnauthorized());
        access.revoke();
        mvc.perform(read(ME)).andExpect(status().isUnauthorized());
        verifyNoInteractions(users, auth, jwt, monitor, subscriptions);
    }

    @Test
    void ownerAndSubscriptionAreRevalidatedForEveryRequest() throws Exception {
        when(subscriptions.isActivePro(owner)).thenReturn(false);
        mvc.perform(read(ME)).andExpect(status().isForbidden());
        mvc.perform(read(BASE + "eight-signal")).andExpect(status().isForbidden());
        when(subscriptions.isActivePro(owner)).thenReturn(true);
        owner.setRole(Role.USER);
        mvc.perform(read(BASE + "riemann")).andExpect(status().isUnauthorized());
        when(users.findFirstByEmailIgnoreCaseOrderByCreatedAtAsc(OWNER)).thenReturn(Optional.empty());
        mvc.perform(read(ME)).andExpect(status().isUnauthorized());
        verifyNoInteractions(auth, monitor);
    }
}
