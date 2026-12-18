package com.bitman.justbuy.service;

import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.Base64;
import java.util.function.LongSupplier;

/** A single, process-local capability for the scheduled formula card check. No HTTP issuer. */
@Service
public final class FormulaProbeAccess {
    public static final String PREFIX = "fp1_";
    public static final String AUTHORITY = "ROLE_FORMULA_PROBE";
    private static final long LIFETIME_NANOS = Duration.ofSeconds(150).toNanos();
    private final SecureRandom random = new SecureRandom();
    private final LongSupplier nanos;
    private byte[] active;
    private long issuedAt;

    public FormulaProbeAccess() {
        this(System::nanoTime);
    }

    FormulaProbeAccess(LongSupplier nanos) {
        this.nanos = nanos;
    }

    public synchronized String issue() {
        byte[] entropy = new byte[32];
        random.nextBytes(entropy);
        String token = PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(entropy);
        active = token.getBytes(StandardCharsets.US_ASCII);
        issuedAt = nanos.getAsLong();
        return token;
    }

    public synchronized void revoke() {
        active = null;
    }

    public synchronized boolean accepts(String token) {
        if (active == null) return false;
        if (nanos.getAsLong() - issuedAt >= LIFETIME_NANOS) {
            revoke();
            return false;
        }
        return token != null && token.length() == active.length
            && MessageDigest.isEqual(active, token.getBytes(StandardCharsets.US_ASCII));
    }
}
