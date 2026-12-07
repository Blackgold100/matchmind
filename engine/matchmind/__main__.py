"""Command line (run from the engine/ folder).

  python -m matchmind export     # download data, refit, write ../data/*.json  (GitHub Actions runs this)
  python -m matchmind backtest   # test the model on past games and refit calibration (~5 min)
"""
from __future__ import annotations

import json
import logging
import sys

import numpy as np

from . import backtest, calibrate, config, picks


def cmd_backtest() -> None:
    bt = backtest.run(leagues=config.DEFAULT_LEAGUES)
    bt.to_csv(config.DATA_DIR / "backtest.csv", index=False)
    summary = backtest.evaluate(bt)

    # Fit calibration on the first half, judge pick lists on the unseen second half.
    bt = bt.sort_values("kickoff").reset_index(drop=True)
    half = len(bt) // 2
    calibrate.fit(bt.iloc[:half])
    test = bt.iloc[half:]
    rows = {"rollover": [], "safest": [], "super": []}
    for _, r in test.iterrows():
        raw = {k[2:]: r[k] for k in r.index if k.startswith("p_")}
        goal = calibrate.apply({k: raw[k] for k in picks.GOAL_MARKETS if k in raw})
        oneX2 = backtest.blend(raw, picks.markets.implied_probs(r), picks.MODEL_WEIGHT_1X2)
        probs = {**raw, **goal, **oneX2, "1X": oneX2["1"] + oneX2["X"], "X2": oneX2["X"] + oneX2["2"]}
        probs = {k: min(max(v, 1 - picks.PROB_CAP), picks.PROB_CAP) for k, v in probs.items()}
        if probs["O0.5"] >= config.ROLLOVER_MIN_PROB:
            rows["rollover"].append((probs["O0.5"], backtest.outcome("O0.5", r.hg, r.ag)))
        safe = max(picks.SAFE_MARKETS, key=lambda m: probs.get(m, 0))
        if probs[safe] >= config.SAFE_ACCA_MIN_PROB:
            rows["safest"].append((probs[safe], backtest.outcome(safe, r.hg, r.ag)))
        cands = [(probs[m], m) for m in picks.BEST_PICK_MARKETS
                 if 1 + (1 / probs[m] - 1) * picks.BOOKIE_CUT >= config.MIN_PICK_ODDS]
        if cands:
            p, m = max(cands)
            if p >= config.SUPER_ACCA_MIN_PROB:
                rows["super"].append((p, backtest.outcome(m, r.hg, r.ag)))
    labels = {"rollover": "Rollover legs (at least 1 goal, 90%+)",
              "safest": "Safest Acca legs (80%+)", "super": "Super Acca legs (70%+)"}
    summary["picks"] = [{"label": labels[k], "n": len(v), "won": int(sum(w for _, w in v)),
                         "hit": round(float(np.mean([w for _, w in v])), 3) if v else 0,
                         "expected": round(float(np.mean([p for p, _ in v])), 3) if v else 0}
                        for k, v in rows.items()]
    summary["picks_period"] = (f"{test['kickoff'].min():%b %Y} – {test['kickoff'].max():%b %Y}"
                               if len(test) else "")
    summary["period"] = f"{bt['kickoff'].min():%b %Y} – {bt['kickoff'].max():%b %Y}"
    calibrate.fit(bt)  # final calibration uses every game
    (config.DATA_DIR / "backtest_summary.json").write_text(json.dumps(summary, indent=1, default=str))
    print(json.dumps({k: summary[k] for k in ("matches", "picks", "period", "picks_period")}, indent=1))


def cmd_export() -> None:
    from .export import run
    run()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    {"backtest": cmd_backtest, "export": cmd_export}.get(cmd, lambda: print(__doc__))()


if __name__ == "__main__":
    main()
