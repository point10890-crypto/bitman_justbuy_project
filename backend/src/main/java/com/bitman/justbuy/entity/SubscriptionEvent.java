package com.bitman.justbuy.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.Immutable;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.util.UUID;

/** Immutable transition facts. Do not copy names, email or bank details into the journal. */
@Entity
@Immutable
@Table(name = "subscription_events")
public class SubscriptionEvent {
    public enum Action { APPLIED, CONFIRMED, APPROVED, REJECTED, REVOKED, ADJUSTED, EXPIRED }

    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    @Column(nullable = false) private UUID memberId;
    private UUID operatorId;
    @Column(length = 24, nullable = false) private String eventType;
    @Column(length = 32) private String planId;
    @Column(nullable = false) private boolean renewal;
    private Integer amountKrw;
    private LocalDateTime requestedAt;
    @Column(nullable = false) private LocalDateTime recordedAt;
    @Column(length = 7, nullable = false) private String periodKey;
    private LocalDate accessUntil;

    protected SubscriptionEvent() {}

    public SubscriptionEvent(UUID memberId, UUID operatorId, Action action, SubscriptionPlan plan,
                             boolean renewal, LocalDateTime requestedAt, LocalDateTime recordedAt, LocalDate accessUntil) {
        this.memberId = memberId;
        this.operatorId = operatorId;
        this.eventType = action.name();
        this.planId = plan == null ? null : plan.name();
        this.renewal = renewal;
        if (action == Action.CONFIRMED) {
            if (operatorId == null || plan == null) throw new IllegalArgumentException("입금 확인 정보가 필요합니다.");
            this.amountKrw = plan.getPrice();
        }
        this.requestedAt = requestedAt;
        this.recordedAt = recordedAt;
        this.periodKey = YearMonth.from(recordedAt).toString();
        this.accessUntil = accessUntil;
    }

    public record History(long id, String eventType, String planId, boolean renewal, Integer amountKrw,
                          LocalDateTime recordedAt, LocalDate accessUntil) {}

    public History history() {
        return new History(id, eventType, planId, renewal, amountKrw, recordedAt, accessUntil);
    }
}
