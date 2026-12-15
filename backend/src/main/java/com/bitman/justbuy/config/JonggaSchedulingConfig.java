package com.bitman.justbuy.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/** The 14:50 multi-agent analysis can occupy the regular scheduler for several minutes. */
@Configuration(proxyBeanMethods = false)
public class JonggaSchedulingConfig {
    // Leave the default queue for scheduled analyses. A slow investor-flow request
    // must not delay the breakout scan or the lightweight daily warm-up.
    @Bean(defaultCandidate = false)
    public ThreadPoolTaskScheduler marketScanScheduler() {
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(3);
        scheduler.setThreadNamePrefix("market-scan-");
        scheduler.setRemoveOnCancelPolicy(true);
        return scheduler;
    }

    @Bean(defaultCandidate = false)
    public ThreadPoolTaskScheduler jonggaPrecloseScheduler() {
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(1);
        scheduler.setThreadNamePrefix("jongga-preclose-");
        scheduler.setRemoveOnCancelPolicy(true);
        return scheduler;
    }
}
