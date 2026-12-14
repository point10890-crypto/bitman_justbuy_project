package com.bitman.justbuy.dto;

import com.bitman.justbuy.entity.User;
import com.fasterxml.jackson.annotation.JsonInclude;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.UUID;

public record UserDto(
    UUID id,
    String email,
    String name,
    String role,
    String subscription,
    String subscriptionPlan,
    String requestedSubscriptionPlan,
    String depositorName,
    LocalDateTime subscriptionRequestedAt,
    LocalDate subscriptionEndDate,
    LocalDateTime subscriptionApprovedAt,
    LocalDateTime createdAt,
    /** 텔레그램 연결 여부. chat id 원문은 내려주지 않는다(노출 시 타인이 사칭 발송 가능). */
    boolean telegramLinked,
    /** 관리자 회원 목록용. 현재 신청의 입금 확인에는 subscriptionRequestedAt만 사용한다. */
    @JsonInclude(JsonInclude.Include.NON_NULL) LocalDateTime lastSubscriptionRequestedAt
) {
    public static UserDto from(User user) {
        return forAdminList(user, null);
    }

    public static UserDto forAdminList(User user, LocalDateTime lastRequest) {
        return new UserDto(
            user.getId(),
            user.getEmail(),
            user.getName(),
            user.getRole().name(),
            user.getSubscription().name(),
            user.getSubscriptionPlan() == null ? null : user.getSubscriptionPlan().name(),
            user.getRequestedSubscriptionPlan() == null ? null : user.getRequestedSubscriptionPlan().name(),
            user.getDepositorName(),
            user.getSubscriptionRequestedAt(),
            user.getSubscriptionEndDate(),
            user.getSubscriptionApprovedAt(),
            user.getCreatedAt(),
            user.getTelegramChatId() != null && !user.getTelegramChatId().isBlank(),
            lastRequest
        );
    }
}
