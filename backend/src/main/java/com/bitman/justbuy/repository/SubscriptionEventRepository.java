package com.bitman.justbuy.repository;

import com.bitman.justbuy.entity.SubscriptionEvent;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.Repository;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.UUID;

public interface SubscriptionEventRepository extends Repository<SubscriptionEvent, Long> {
    SubscriptionEvent save(SubscriptionEvent event);

    List<SubscriptionEvent> findTop20ByMemberIdOrderByIdDesc(UUID memberId);

    interface Totals {
        String getPeriodKey();
        String getEventType();
        Boolean getRenewal();
        long getEntries();
        Long getAmount();
    }

    @Query("""
        select e.periodKey as periodKey, e.eventType as eventType, e.renewal as renewal,
               count(e.id) as entries, sum(e.amountKrw) as amount
          from SubscriptionEvent e
         where e.periodKey between :first and :last
         group by e.periodKey, e.eventType, e.renewal
        """)
    List<Totals> totals(@Param("first") String first, @Param("last") String last);
}
