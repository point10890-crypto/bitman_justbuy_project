package com.bitman.justbuy.config;

import com.bitman.justbuy.service.JonggaPrecloseScanner;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.task.TaskSchedulingAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Configuration;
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
