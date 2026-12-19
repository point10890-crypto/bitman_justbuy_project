-- One immutable publication, including genuine zero-hit scans. Times are epoch milliseconds.
CREATE TABLE IF NOT EXISTS formula_scans (
    trade_day DATE NOT NULL,
    snapshot_ms BIGINT NOT NULL,
    eight_partial BOOLEAN NOT NULL,
    riemann_partial BOOLEAN NOT NULL,
    PRIMARY KEY (trade_day, snapshot_ms)
);

CREATE TABLE IF NOT EXISTS formula_hits (
    trade_day DATE NOT NULL,
    strategy VARCHAR(16) NOT NULL,
    code VARCHAR(6) NOT NULL,
    snapshot_ms BIGINT NOT NULL,
    stock_name VARCHAR(120) NOT NULL,
    observed_ms BIGINT NOT NULL,
    detected_price BIGINT NOT NULL CHECK (detected_price > 0),
    evidence VARCHAR(600) NOT NULL,
    PRIMARY KEY (trade_day, strategy, code, snapshot_ms),
    FOREIGN KEY (trade_day, snapshot_ms) REFERENCES formula_scans (trade_day, snapshot_ms)
);

-- The same symbol can have different entry prices across strategies and days.
CREATE TABLE IF NOT EXISTS formula_marks (
    code VARCHAR(6) PRIMARY KEY,
    first_day DATE NOT NULL,
    price_day DATE NOT NULL,
    price_ms BIGINT NOT NULL,
    price BIGINT NOT NULL CHECK (price > 0),
    kind VARCHAR(8) NOT NULL CHECK (kind IN ('LIVE', 'DAILY'))
);
