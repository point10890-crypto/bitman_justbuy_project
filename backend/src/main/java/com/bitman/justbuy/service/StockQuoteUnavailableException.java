package com.bitman.justbuy.service;

/** The requested stock could not be verified before starting any paid AI work. */
public final class StockQuoteUnavailableException extends RuntimeException {
    public StockQuoteUnavailableException(String message) {
        super(message);
    }
}
