package com.bitman.justbuy.service;

import com.bitman.justbuy.entity.User;
import com.bitman.justbuy.entity.Role;
import com.bitman.justbuy.entity.SubscriptionStatus;
import com.bitman.justbuy.repository.UserRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionOperations;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 구독 만료 D-3 / D-1 예고를 회원 텔레그램으로 보낸다.
 *
 * <p>발송 후 {@code expiryNoticeFor}(예고를 보낸 대상 종료일)와
 * {@code expiryNoticeStage}(마지막으로 보낸 단계)를 저장한다. 같은 종료일에 대해
 * 더 급한 단계(3 → 1)로만 다시 보내므로 재실행해도 중복 발송되지 않는다.
 * 회원이 연장하면 종료일이 바뀌어 마커가 자연히 무효가 되고 다음 주기에 다시 예고된다.
 */
@Service
public class MemberExpiryNoticeService {

    private static final Logger log = LoggerFactory.getLogger(MemberExpiryNoticeService.class);
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");

    /** 예고 단계 = 남은 일수. 급한 순서(작은 수)가 뒤에 오도록 정렬해 사용한다. */
    private static final List<Integer> STAGES = List.of(3, 1);

    private final UserRepository userRepository;
    private final TelegramNotifier telegramNotifier;
    private final TransactionOperations memberTransactions;

    @org.springframework.beans.factory.annotation.Autowired
    public MemberExpiryNoticeService(UserRepository userRepository,
                                     org.springframework.beans.factory.ObjectProvider<TelegramNotifier> notifierProvider,
                                     PlatformTransactionManager manager) {
        this.memberTransactions = new TransactionTemplate(manager);
        this.userRepository = userRepository;
        this.telegramNotifier = notifierProvider.getIfAvailable();
    }

    MemberExpiryNoticeService(UserRepository userRepository, TelegramNotifier telegramNotifier) {
        this.userRepository = userRepository;
        this.telegramNotifier = telegramNotifier;
        this.memberTransactions = TransactionOperations.withoutTransaction();
    }

    /** 매일 09:00 KST. 만료 배치(자정) 이후라 이미 끝난 구독은 대상에서 빠져 있다. */
    @Scheduled(cron = "0 0 9 * * *", zone = "Asia/Seoul")
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public void sendExpiryNotices() {
        try {
            run(LocalDate.now(KST));
        } catch (Exception e) {
            log.error("[ExpiryNotice] 예고 배치 실패: {}", e.getMessage(), e);
        }
    }

    /**
     * @param today 기준일
     * @return 단계별 발송 건수
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public Map<String, Integer> run(LocalDate today) {
        Map<String, Integer> sentByStage = new LinkedHashMap<>();
        STAGES.forEach(stage -> sentByStage.put("D-" + stage, 0));

        if (telegramNotifier == null) {
            log.info("[ExpiryNotice] 텔레그램 미설정 — 건너뜀");
            return sentByStage;
        }

        List<LocalDate> targetDates = STAGES.stream().map(today::plusDays).toList();
        List<UUID> candidates = userRepository.findExpiryNoticeTargetIds(targetDates);
        if (candidates.isEmpty()) return sentByStage;

        for (UUID userId : candidates) {
            try {
                Integer stage = memberTransactions.execute(status -> notifyMember(userId, today));
                if (stage != null) sentByStage.merge("D-" + stage, 1, Integer::sum);
            } catch (RuntimeException e) {
                log.error("[ExpiryNotice] 예고 처리 실패 userId={}", userId, e);
            }
        }

        log.info("[ExpiryNotice] 만료 예고 발송: {}", sentByStage);
        return sentByStage;
    }

    private Integer notifyMember(UUID userId, LocalDate today) {
        User user = userRepository.findByIdForUpdate(userId).orElse(null);
        if (user == null || user.getRole() == Role.ADMIN || user.getSubscription() != SubscriptionStatus.PRO
                || user.getTelegramChatId() == null || user.getTelegramChatId().isBlank()) return null;
        LocalDate endDate = user.getSubscriptionEndDate();
        if (endDate == null) return null;

        int stage = (int) java.time.temporal.ChronoUnit.DAYS.between(today, endDate);
        if (!STAGES.contains(stage) || alreadyNotified(user, endDate, stage)) return null;
        if (!telegramNotifier.sendToMember(user.getTelegramChatId(), message(user, endDate, stage))) {
            log.warn("[ExpiryNotice] 발송 실패 userId={}, D-{}", userId, stage);
            return null;
        }

        user.setExpiryNoticeFor(endDate);
        user.setExpiryNoticeStage(stage);
        userRepository.save(user);
        return stage;
    }

    /**
     * 같은 종료일에 대해 이미 같거나 더 급한 단계를 보냈는지.
     * stage 는 남은 일수라 <b>작을수록 급하다</b>.
     */
    static boolean alreadyNotified(User user, LocalDate endDate, int stage) {
        LocalDate sentFor = user.getExpiryNoticeFor();
        Integer sentStage = user.getExpiryNoticeStage();
        if (sentFor == null || sentStage == null) return false;
        if (!sentFor.equals(endDate)) return false;   // 연장 등으로 종료일이 바뀌면 마커 무효
        return sentStage <= stage;
    }

    private static String message(User user, LocalDate endDate, int stage) {
        String rawName = user.getName() == null || user.getName().isBlank() ? "회원" : user.getName();
        // parse_mode=HTML 이므로 회원 이름을 그대로 넣으면 안 된다.
        String name = TelegramNotifier.escapeHtml(rawName);
        StringBuilder sb = new StringBuilder();
        sb.append("[JUST BUY] 이용권 만료 안내\n\n");
        sb.append(name).append("님, 이용권이 ");
        sb.append(stage == 1 ? "내일" : stage + "일 뒤").append(" 만료됩니다.\n");
        sb.append(endDate).append(" 당일까지 이용하실 수 있습니다. (한국 시간)\n\n");
        sb.append("만료되면 단타·스윙·주도주·테마주·종가매매 결과가 잠깁니다.\n");
        sb.append("연장은 앱에서 신청하실 수 있습니다.\n");
        sb.append("https://bitman-justbuy.pages.dev/subscribe");
        return sb.toString();
    }
}
