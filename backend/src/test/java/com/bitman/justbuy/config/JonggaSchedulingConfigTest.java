package com.bitman.justbuy.config;

import com.bitman.justbuy.service.JonggaPrecloseScanner;
import com.bitman.justbuy.service.LeaderConditionEngine;
import com.bitman.justbuy.service.PullbackReboundScanner;
import com.bitman.justbuy.service.ShortTermRealtimeScanner;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.config.YamlPropertiesFactoryBean;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.task.TaskSchedulingAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.ClassPathResource;
import org.springframework.scheduling.TaskScheduler;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;

import java.time.Instant;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

class JonggaSchedulingConfigTest {
    @Configuration(proxyBeanMethods = false)
    @EnableScheduling
    static class SchedulingEnabled {}

    @Test void openScansAndDailyWarmupUseASeparateQueueWithRoomForBothScanners() {
        new ApplicationContextRunner().withConfiguration(AutoConfigurations.of(TaskSchedulingAutoConfiguration.class))
            .withUserConfiguration(SchedulingEnabled.class, JonggaSchedulingConfig.class)
            .run(context -> {
                var scheduler = context.getBean("marketScanScheduler", TaskScheduler.class);
                assertThat(scheduler).isNotSameAs(context.getBean("taskScheduler"))
                    .isNotSameAs(context.getBean("jonggaPrecloseScheduler"));
                assertThat(PullbackReboundScanner.class.getMethod("warm").getAnnotation(Scheduled.class)
                    .scheduler()).isEqualTo("marketScanScheduler");
                for (Class<?> scanner : new Class<?>[]{ShortTermRealtimeScanner.class, LeaderConditionEngine.class}) {
                    var opening = scanner.getMethod("openingScan").getAnnotation(Scheduled.class);
                    assertThat(opening.zone()).isEqualTo("Asia/Seoul");
                    assertThat(opening.cron()).isEqualTo((scanner == LeaderConditionEngine.class ? "45" : "20") + " 0 9 * * MON-FRI");
                    assertThat(opening.scheduler()).isEqualTo("marketScanScheduler");
                    assertThat(scanner.getMethod("scheduledScan").getAnnotation(Scheduled.class).scheduler())
                        .isEqualTo(opening.scheduler());
                }
                var release = new CountDownLatch(1);
                var started = new CountDownLatch(3);
                try {
                    for (int i = 0; i < 3; i++) scheduler.schedule(() -> {
                        started.countDown();
                        try { release.await(8, TimeUnit.SECONDS); }
                        catch (InterruptedException ex) { Thread.currentThread().interrupt(); }
                    }, Instant.now());
                    assertThat(started.await(3, TimeUnit.SECONDS)).isTrue();
                } finally {
                    release.countDown();
                }
            });
    }

    @Test void closingScansWaitTenSecondsForTheLastKisMinuteToSettle() throws NoSuchMethodException {
        var schedule = JonggaPrecloseScanner.class.getMethod("scheduledScan").getAnnotation(Scheduled.class);
        String cron = "10 41,46,51,53 14 * * MON-FRI";
        assertThat(schedule.zone()).isEqualTo("Asia/Seoul");
        assertThat(schedule.cron()).isEqualTo("${bitman.jongga.preclose.cron:" + cron + "}");
        var yaml = new YamlPropertiesFactoryBean();
        yaml.setResources(new ClassPathResource("application.yml"));
        assertThat(yaml.getObject().getProperty("bitman.jongga.preclose.cron"))
            .isEqualTo("${BITMAN_JONGGA_PRECLOSE_CRON:" + cron + "}");
    }

    @Test void aBusyDefaultQueueCannotDelayTheClosingScan() {
        new ApplicationContextRunner().withConfiguration(AutoConfigurations.of(TaskSchedulingAutoConfiguration.class))
            .withUserConfiguration(SchedulingEnabled.class, JonggaSchedulingConfig.class)
            .run(context -> {
                var primary = context.getBean("taskScheduler", TaskScheduler.class);
                String dedicated = JonggaPrecloseScanner.class.getMethod("scheduledScan")
                    .getAnnotation(Scheduled.class).scheduler();
                var close = context.getBean(dedicated, TaskScheduler.class);
                assertThat(close).isNotSameAs(primary);
                var started = new CountDownLatch(1);
                var release = new CountDownLatch(1);
                var observed = new CountDownLatch(1);
                try {
                    primary.schedule(() -> {
                        started.countDown();
                        try { release.await(8, TimeUnit.SECONDS); }
                        catch (InterruptedException ex) { Thread.currentThread().interrupt(); }
                    }, Instant.now());
                    assertThat(started.await(3, TimeUnit.SECONDS)).isTrue();
                    close.schedule(observed::countDown, Instant.now());
                    assertThat(observed.await(3, TimeUnit.SECONDS)).isTrue();
                } finally {
                    release.countDown();
                }
            });
    }
}
