package com.bitman.justbuy.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/** The 14:50 multi-agent analysis can occupy the regular scheduler for several minutes. */
@Configuration(proxyBeanMethods = false)
public class JonggaSchedulingConfig {
    // Preserve Boot's default scheduler and its configuration for every other @Scheduled job.
    @Bean(defaultCandidate = false)
    public ThreadPoolTaskScheduler jonggaPrecloseScheduler() {
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(1);
        scheduler.setThreadNamePrefix("jongga-preclose-");
        scheduler.setRemoveOnCancelPolicy(true);
        return scheduler;
    }
}
