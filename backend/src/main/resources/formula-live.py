"""Evaluate dated KIS UN candles without making provider requests."""
import json
import sys
from pathlib import Path

from backtest import eight_selector as selector


def evaluate(batch, technical_evaluator=None):
    dates = set()
    original = []
    checked = 0
    riemann = []
    technical_checked = 0
    for row in batch["rows"]:
        candles = row["bars"]
        dates.update(int(bar["date"]) for bar in candles[:-1])
        if technical_evaluator is not None:
            technical = technical_evaluator(candles)
            if technical is not None:
                technical_checked += 1
                if riemann_passes_technical(technical):
                    riemann.append(dict(code=row["code"], name=row["name"], observed_at=row["observed_at"],
                                        close=candles[-1]["close"], conditions=technical))
        signal = selector.evaluate_eight(candles[-300:], batch["day"])
        if signal["status"] == "data_error":
            continue
        checked += 1
        if signal["detected"]:
            original.append(row)

    index = selector._index(json.loads((selector.qr.OUT / "manifest.json").read_bytes()))
    archives = {}
    errors = []
    recent_count = 0
    common_count = 0
    selected = []
    for row in original:
        try:
            archives[row["code"]] = selector._archived(row["code"], index, selector.qr.DATA, selector.qr.CUTOFF)
        except (OSError, ValueError, KeyError):
            errors.append(row["code"])
    archive_dates = selector._calendar(archives)
    recent_dates = selector.np.array(sorted(dates), dtype=int)
    for row in original:
        recent = selector.history_stats(row["bars"][:-1], recent_dates)
        if not selector.passes(recent["all"]):
            continue
        recent_count += 1
        if row["code"] not in archives:
            continue
        archive = selector.history_stats(archives[row["code"]], archive_dates)
        if not selector.passes(archive["all"]):
            continue
        common_count += 1
        if selector.passes(recent["spaced"], min_n=1):
            selected.append(dict(code=row["code"], name=row["name"], observed_at=row["observed_at"],
                                 selected=True, recent=recent, archive=archive))
    selected.sort(key=lambda row: (-row["recent"]["all"]["rate"], row["code"]))
    return dict(day=batch["day"], through=batch["through"], archive_through=selector.qr.CUTOFF,
                market="UN", environment=batch["environment"], snapshot_time=batch["finished"],
                input_count=checked, archive_missing=len(errors),
                counts=dict(original=len(original), recent=recent_count, common=common_count, selected=len(selected)),
                rows=selected, riemann=dict(checked=technical_checked, candidates=riemann))


if __name__ == "__main__":
    payload = json.loads(Path(sys.argv[1]).read_bytes())
    if "recheck" in payload:
        # The price can move between chart collection and trade verification.
        # Recompute every technical clause on the exact quoted candle used by A/G/S/T.
        result = {}
        for row in payload["recheck"]:
            checks = riemann_technical(row["bars"])
            result[row["code"]] = None if checks is None else dict(
                passed=riemann_passes_technical(checks), conditions=checks)
    else:
        result = evaluate(payload, riemann_technical)
    Path(sys.argv[2]).write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf8")
