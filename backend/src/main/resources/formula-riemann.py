"""Technical conditions for the Riemann quality-stock formula."""
import numpy as np


def riemann_ema(values, period):
    state = float(values[0])
    result = [state]
    for value in values[1:]:
        state += (float(value) - state) * (2 / (period + 1))
        result.append(state)
    return np.asarray(result)


def riemann_technical(bars):
    """Return measured technical clauses, or None when inputs are insufficient."""
    if len(bars) < 60 or any(b["volume"] <= 0 for b in bars[-21:]):
        return None
    c, h, low, o, vol = (np.array([b[key] for b in bars], dtype=float)
                         for key in ("close", "high", "low", "open", "volume"))
    macd = c - riemann_ema(c, 21)
    signal = riemann_ema(macd, 9)
    change = np.diff(c)
    up, down = np.maximum(change, 0), np.maximum(-change, 0)
    gain, loss = np.mean(up[:14]), np.mean(down[:14])
    for increase, decrease in zip(up[14:], down[14:]):
        gain, loss = (gain * 13 + increase) / 14, (loss * 13 + decrease) / 14
    rsi = 100 * gain / (gain + loss) if gain + loss else None
    fast = []
    for end in range(len(c) - 5, len(c)):
        hi, lo = max(h[end - 11:end + 1]), min(low[end - 11:end + 1])
        if hi == lo:
            return None
        fast.append(100 * (c[end] - lo) / (hi - lo))
    slow_k = np.mean(fast)
    typical = (h[-20:] + low[-20:] + c[-20:]) / 3
    mean = np.mean(typical)
    deviation = np.mean(np.abs(typical - mean))
    if rsi is None or deviation == 0:
        return None
    midpoint = (h + low) / 2
    checks = dict(
        B=5000 <= c[-1] <= 99999999,
        C=macd[-2] <= signal[-2] and macd[-1] > signal[-1],
        D=c[-1] > o[-1],
        E=100 * c[-1] >= 101 * c[-2],
        F=5 * vol[-1] >= np.mean(vol[-5:]),
        H=np.mean(c[-3:]) < c[-1],
        I=rsi >= 30,
        J=slow_k >= 30,
        K=(typical[-1] - mean) / (.015 * deviation) >= 0,
        L=c[-1] > c[-2],
        M=any(low[i] > max(low[i - 4:i]) for i in range(len(c) - 7, len(c))),
        N=c[-1] > midpoint[-1],
        O=midpoint[-2] < midpoint[-3] and midpoint[-1] > midpoint[-2],
        P=midpoint[-1] > midpoint[-2],
        Q=midpoint[-1] > midpoint[-2],
        R=midpoint[-2] > midpoint[-3],
    )
    return {key: bool(value) for key, value in checks.items()}


def riemann_passes_technical(checks):
    return (all(checks[key] for key in "BCDEFHIJKNOP")
            and (checks["L"] or checks["M"]) and (checks["Q"] or checks["R"]))
