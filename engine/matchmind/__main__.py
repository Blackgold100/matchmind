"""Command line (run from the engine/ folder).

  python -m matchmind export     # download data, refit, write ../data/*.json  (GitHub Actions runs this)
  python -m matchmind backtest   # test the model on past games and refit calibration (~5 min)
"""
from __future__ import annotations

import json
import logging
import sys
from datetime import date

import numpy as np

from . import backtest, calibrate, config, picks


def cmd_backtest() -> None:
    bt = backtest.run()
    bt.to_csv(config.DATA_DIR / "backtest.csv", index=False)
    summary = backtest.evaluate(bt)

    # Fit calibration on the first half, judge pick lists on the unseen second half.
    bt = bt.sort_values("kickoff").reset_index(drop=True)
    half = len(bt) // 2
    calibrate.fit(bt.iloc[:half])
    test = bt.iloc[half:]
    # Uses the same functions as the live picks, so the test can't drift from the site.
    rows = {"rollover": [], "safest": [], "super": [], "odds2": [], "odds3": [], "long5": [], "long10": []}
    days: dict[str, list] = {}
    scores = {}
    raw_keys = [c[2:] for c in test.columns if c.startswith("p_")]
    test_raw = test[[f"p_{k}" for k in raw_keys]].to_numpy()
    for i, r in enumerate(test.itertuples(index=False)):
        raw = dict(zip(raw_keys, test_raw[i]))
        p = picks.Prediction(id=str(i), league=r.league, kickoff=r.kickoff.to_pydatetime(), home=r.home, away=r.away,
                             xg_home=0, xg_away=0, probs=picks.final_probs(raw), odds={}, top_scores=[],
                             quality=r.quality)
        if p.quality < 0.4:
            continue
        scores[p.id] = (r.hg, r.ag)
        if p.probs["O0.5"] >= 0.90:
            rows["rollover"].append((p.probs["O0.5"], backtest.outcome("O0.5", r.hg, r.ag)))
        safe = picks.safest_acca([p], legs=1)["legs"]
        if safe:
            rows["safest"].append((safe[0]["prob"], backtest.outcome(safe[0]["market"], r.hg, r.ag)))
        best = picks.best_pick(p)
        if best and best["prob"] >= config.SUPER_ACCA_MIN_PROB:
            rows["super"].append((best["prob"], backtest.outcome(best["market"], r.hg, r.ag)))
        if r.league in config.DEFAULT_LEAGUES:
            days.setdefault(p.local_kickoff.strftime("%Y-%m-%d"), []).append(p)
    for preds in days.values():
        for t in config.TARGETS:
            found = picks.target_slip(preds, t, options=1)["slips"]
            if found:
                won = all(backtest.outcome(l["market"], *scores[l["match_id"]]) for l in found[0]["legs"])
                rows[f"odds{t}"].append((found[0]["combined_prob"], won))
    dates = {d: date.fromisoformat(d) for d in sorted(days)}
    for start in dates.values():
        week = [p for d, day in dates.items() if 0 <= (day - start).days < config.LONG_SHOT_DAYS for p in days[d]]
        for k in config.LONG_SHOTS:
            acca = picks.long_shot(week, k)
            if acca["legs"]:
                won = all(backtest.outcome(l["market"], *scores[l["match_id"]]) for l in acca["legs"])
                rows[f"long{k}"].append((acca["combined_prob"], won))
    labels = {"rollover": "Games rated 90%+ for at least 1 goal",
              "safest": "Safest Acca legs (80%+)", "super": "Super Acca legs (70%+)",
              "odds2": "2 Odds slips (one a day)", "odds3": "3 Odds slips (one a day)",
              "long5": "Long Shot 5 slips (one a day)", "long10": "Long Shot 10 slips (one a day)"}
    summary["picks"] = [{"key": k, "label": labels[k], "n": len(v), "won": int(sum(w for _, w in v)),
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
