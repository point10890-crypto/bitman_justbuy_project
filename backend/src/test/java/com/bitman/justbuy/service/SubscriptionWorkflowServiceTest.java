package com.bitman.justbuy.service;

import com.bitman.justbuy.entity.SubscriptionStatus;
import com.bitman.justbuy.entity.Role;
import com.bitman.justbuy.entity.User;
import com.bitman.justbuy.repository.SubscriptionEventRepository;
import com.bitman.justbuy.repository.UserRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.mockito.Mockito.lenient;

@ExtendWith(MockitoExtension.class)
class SubscriptionWorkflowServiceTest {

    @Mock UserRepository userRepository;
    @Mock SubscriptionEventRepository events;
    @Mock PasswordEncoder passwordEncoder;

    SubscriptionService service;

    @BeforeEach
    void setUp() {
        ObjectProvider<TelegramNotifier> notifierProvider = mock(ObjectProvider.class);
        lenient().when(notifierProvider.getIfAvailable()).thenReturn(null);
        service = new SubscriptionService(userRepository, passwordEncoder, notifierProvider, events);
    }

    @Test
    void manualChangesCannotCreateAnApplicationOrCountAMissingDepositor() {
        UUID memberId = UUID.randomUUID();
        UUID operator = UUID.randomUUID();
        User user = new User("fixture@example.invalid", "fixture", "hash");
        user.setSubscription(SubscriptionStatus.PRO);
        LocalDate paidUntil = LocalDate.now().plusMonths(2);
        user.setSubscriptionEndDate(paidUntil);
        when(userRepository.findByIdForUpdate(memberId)).thenReturn(Optional.of(user));

        assertThatThrownBy(() -> service.adminUpdateUser(memberId, null, null, "PENDING", operator))
            .isInstanceOf(IllegalStateException.class).hasMessageContaining("회원이 이용권을 신청");
        assertThat(user.getSubscriptionEndDate()).isEqualTo(paidUntil);
        user.setSubscription(SubscriptionStatus.PENDING);
        user.setSubscriptionRequestedAt(LocalDateTime.now());
        user.setDepositorName("  ");
        var decision = new SubscriptionService.Decision(user.getSubscriptionRequestedAt(),
            com.bitman.justbuy.entity.SubscriptionPlan.MONTHLY, 30000);
        assertThatThrownBy(() -> service.approveSubscription(memberId, operator, decision))
            .isInstanceOf(IllegalStateException.class).hasMessageContaining("입금자명");
        assertThat(user.getSubscription()).isEqualTo(SubscriptionStatus.PENDING);
        assertThat(user.getSubscriptionEndDate()).isEqualTo(paidUntil);
    }

    @Test
    void applyForSubscription_trimsDepositorAndGrantsNoAccessToAnExpiredMember() {
        UUID userId = UUID.randomUUID();
        User user = new User("member@example.com", "member", "hash");
        user.setSubscription(SubscriptionStatus.PRO);
        user.setSubscriptionEndDate(LocalDate.now().minusDays(1));

        when(userRepository.findByIdForUpdate(userId)).thenReturn(Optional.of(user));
        when(userRepository.save(user)).thenReturn(user);
        var dto = service.applyForSubscription(userId, "  Hong Gil Dong  ");

        assertThat(dto.subscription()).isEqualTo("PENDING");
        assertThat(user.getDepositorName()).isEqualTo("Hong Gil Dong");
        assertThat(user.getSubscriptionRequestedAt()).isNotNull();
        // 이 테스트가 지키려던 것은 "만료 회원에게 이용 권한이 남지 않는다" 이다.
        // 종료일을 지워서 그걸 달성하면 재구독 신청이 신규 가입과 구별되지 않으므로,
        // 이력은 남기고 접근 여부로 단언한다. (RenewalKeepsHistoryTest 가 이력을 고정한다.)
        assertThat(service.isActivePro(user)).isFalse();
        assertThat(user.getSubscriptionEndDate()).isNotNull();
        verify(userRepository).save(user);
    }

    @Test
    void getPendingSubscriptionsReturnsNewestApprovalRequestsFirst() {
        User older = new User("older@example.com", "older", "hash");
        older.setSubscription(SubscriptionStatus.PENDING);
        ReflectionTestUtils.setField(older, "createdAt", LocalDateTime.of(2026, 5, 1, 9, 0));
        older.setSubscriptionRequestedAt(LocalDateTime.of(2026, 6, 1, 9, 0));

        User newest = new User("newest@example.com", "newest", "hash");
        newest.setSubscription(SubscriptionStatus.PENDING);
        ReflectionTestUtils.setField(newest, "createdAt", LocalDateTime.of(2026, 1, 1, 11, 30));
        newest.setSubscriptionRequestedAt(LocalDateTime.of(2026, 6, 17, 11, 30));

        when(userRepository.findBySubscription(SubscriptionStatus.PENDING))
            .thenReturn(List.of(older, newest));

        var pending = service.getPendingSubscriptions();

        assertThat(pending)
            .extracting(dto -> dto.email())
            .containsExactly("newest@example.com", "older@example.com");
    }

    @Test
    void pendingSortUsesRequestTimeThenNameAndTextIdAndNeverSubstitutesRegistrationTime() {
        var at = LocalDateTime.of(2026, 12, 16, 9, 30);
        var missing = pending("가람", "00000000", null);
        ReflectionTestUtils.setField(missing, "createdAt", at.plusHours(1));
        var first = pending("가람", "10000000", at);
        var second = pending("가람", "f0000000", at);
        var third = pending("하늘", "01000000", at);
        var renewal = pending("하늘", "20000000", at.plusNanos(1_000));
        renewal.setSubscriptionEndDate(at.toLocalDate().plusMonths(1));
        when(userRepository.findBySubscription(SubscriptionStatus.PENDING))
            .thenReturn(List.of(missing, third, second, first, renewal));

        var result = service.getPendingSubscriptions();

        assertThat(result).extracting(member -> member.id()).containsExactly(
            renewal.getId(), first.getId(), second.getId(), third.getId(), missing.getId());
        assertThat(result.getLast().subscriptionRequestedAt()).isNull();
    }

    @Test
    void adminUsersKeepRepositoryOrderAndDistinguishCurrentRequestsFromHistory() {
        var at = LocalDateTime.of(2026, 12, 16, 9, 30);
        var legacy = pending("가람", "10000000", null);
        legacy.setSubscription(SubscriptionStatus.PRO);
        legacy.setSubscriptionApprovedAt(at.plusDays(1));
        var approved = pending("다온", "20000000", null);
        approved.setSubscription(SubscriptionStatus.PRO);
        var current = pending("하늘", "30000000", at);
        var previous = mock(SubscriptionEventRepository.LastRequest.class);
        when(previous.getMemberId()).thenReturn(approved.getId());
        when(previous.getRequestedAt()).thenReturn(at.minusDays(1));
        when(events.lastRequests()).thenReturn(List.of(previous));
        when(userRepository.findAll()).thenReturn(List.of(legacy, approved, current));

        var result = service.getAllUsers();

        assertThat(result).extracting(member -> member.id())
            .containsExactly(legacy.getId(), approved.getId(), current.getId());
        assertThat(result.get(0).lastSubscriptionRequestedAt()).isNull();
        assertThat(result.get(1).subscriptionRequestedAt()).isNull();
        assertThat(result.get(1).lastSubscriptionRequestedAt()).isEqualTo(at.minusDays(1));
        assertThat(result.get(2).subscriptionRequestedAt()).isEqualTo(at);
        assertThat(result.get(2).lastSubscriptionRequestedAt()).isEqualTo(at);
    }

    private static User pending(String name, String idPrefix, LocalDateTime requestedAt) {
        User user = new User(idPrefix + "@example.invalid", name, "hash");
        ReflectionTestUtils.setField(user, "id", UUID.fromString(idPrefix + "-0000-4000-8000-000000000000"));
        user.setSubscription(SubscriptionStatus.PENDING);
        user.setSubscriptionRequestedAt(requestedAt);
        return user;
    }

    @Test
    void applyForSubscription_allowsActiveProRenewalAndBlankDepositorFails() {
        UUID userId = UUID.randomUUID();
        User user = new User("pro@example.com", "pro", "hash");
        LocalDate currentEndDate = LocalDate.now().plusDays(7);
        user.setSubscription(SubscriptionStatus.PRO);
        user.setSubscriptionEndDate(currentEndDate);
        when(userRepository.findByIdForUpdate(userId)).thenReturn(Optional.of(user));
        when(userRepository.save(user)).thenReturn(user);

        var dto = service.applyForSubscription(userId, "payer");

        assertThat(dto.subscription()).isEqualTo("PENDING");
        assertThat(user.getSubscriptionEndDate()).isEqualTo(currentEndDate);
        assertThat(user.getDepositorName()).isEqualTo("payer");
        assertThat(user.getSubscriptionRequestedAt()).isNotNull();

        user.setSubscription(SubscriptionStatus.FREE);
        assertThatThrownBy(() -> service.applyForSubscription(userId, "   "))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("입금자명");
    }

    @Test
    void adminUpdateUser_pendingClearsEndDateAndFreeClearsDepositor() {
        UUID userId = UUID.randomUUID();
        User user = new User("member@example.com", "member", "hash");
        user.setSubscription(SubscriptionStatus.PRO);
        user.setSubscriptionEndDate(LocalDate.now().plusDays(7));
        user.setDepositorName("payer");

        when(userRepository.findByIdForUpdate(userId)).thenReturn(Optional.of(user));
        when(userRepository.save(user)).thenReturn(user);

        var pending = service.adminUpdateUser(userId, null, null, "PENDING");
        assertThat(pending.subscription()).isEqualTo("PENDING");
        assertThat(user.getSubscriptionRequestedAt()).isNotNull();
        assertThat(user.getSubscriptionEndDate()).isNull();
        assertThat(user.getDepositorName()).isEqualTo("payer");

        var free = service.adminUpdateUser(userId, null, null, "FREE");
        assertThat(free.subscription()).isEqualTo("FREE");
        assertThat(user.getSubscriptionRequestedAt()).isNull();
        assertThat(user.getSubscriptionEndDate()).isNull();
        assertThat(user.getDepositorName()).isNull();
    }

    @Test
    void adminAccountsCannotBeDowngradedOrRevoked() {
        UUID userId = UUID.randomUUID();
        User admin = new User("admin@example.com", "admin", "hash");
        admin.setRole(Role.ADMIN);
        admin.setSubscription(SubscriptionStatus.PRO);

        when(userRepository.findByIdForUpdate(userId)).thenReturn(Optional.of(admin));

        assertThatThrownBy(() -> service.revokeSubscription(userId))
            .isInstanceOf(IllegalStateException.class)
            .hasMessageContaining("관리자");

        assertThatThrownBy(() -> service.adminUpdateUser(userId, null, null, "FREE"))
            .isInstanceOf(IllegalStateException.class)
            .hasMessageContaining("관리자");
    }

    @Test
    void approvePendingRenewalExtendsFromCurrentEndDate() {
        UUID userId = UUID.randomUUID();
        User user = new User("renewal@example.com", "renewal", "hash");
        LocalDate currentEndDate = LocalDate.now().plusDays(10);
        user.setSubscription(SubscriptionStatus.PENDING);
        user.setSubscriptionEndDate(currentEndDate);

        when(userRepository.findByIdForUpdate(userId)).thenReturn(Optional.of(user));
        when(userRepository.save(user)).thenReturn(user);

        var dto = service.approveSubscription(userId);

        assertThat(dto.subscription()).isEqualTo("PRO");
        assertThat(user.getSubscriptionEndDate()).isEqualTo(currentEndDate.plusMonths(1));
        assertThat(user.getSubscriptionApprovedAt()).isNotNull();
        assertThat(user.getSubscriptionRequestedAt()).isNull();
        verify(userRepository).save(user);
    }

    @Test
    void rejectPendingRenewalRestoresExistingProAccess() {
        UUID userId = UUID.randomUUID();
        User user = new User("renewal-reject@example.com", "renewal", "hash");
        LocalDate currentEndDate = LocalDate.now().plusDays(10);
        user.setSubscription(SubscriptionStatus.PENDING);
        user.setSubscriptionEndDate(currentEndDate);
        user.setDepositorName("payer");

        when(userRepository.findByIdForUpdate(userId)).thenReturn(Optional.of(user));
        when(userRepository.save(user)).thenReturn(user);

        var dto = service.rejectSubscription(userId);

        assertThat(dto.subscription()).isEqualTo("PRO");
        assertThat(user.getSubscriptionEndDate()).isEqualTo(currentEndDate);
        assertThat(user.getDepositorName()).isNull();
        assertThat(user.getSubscriptionRequestedAt()).isNull();
        verify(userRepository).save(user);
    }

    @Test
    void revokeSubscriptionClearsProAccessWindow() {
        UUID userId = UUID.randomUUID();
        User user = new User("pro-revoke@example.com", "pro", "hash");
        user.setSubscription(SubscriptionStatus.PRO);
        user.setSubscriptionEndDate(LocalDate.now().plusDays(10));

        when(userRepository.findByIdForUpdate(userId)).thenReturn(Optional.of(user));
        when(userRepository.save(user)).thenReturn(user);

        var dto = service.revokeSubscription(userId);

        assertThat(dto.subscription()).isEqualTo("FREE");
        assertThat(user.getSubscriptionRequestedAt()).isNull();
        // 접근은 FREE 가 막는다. 종료일/승인일까지 지우면 이 회원이 "구독한 적 없음"으로
        // 분류돼 재구독 유도 대상에서 빠지므로, 이력은 남기고 종료일만 오늘로 당긴다.
        // (MemberTierClassificationTest 가 분류 결과 자체를 고정한다.)
        assertThat(user.getSubscriptionEndDate()).isEqualTo(LocalDate.now());
        assertThat(service.tierOf(user)).isEqualTo(MemberTier.EXPIRED);
        verify(userRepository).save(user);
    }
}
