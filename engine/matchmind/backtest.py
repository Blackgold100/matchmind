"""Walk-forward backtest: refit every two weeks, predict only the next two weeks.

The model never sees a result before predicting it, so the numbers are an honest
estimate of live performance. Run with:  python -m matchmind backtest
"""
from __future__ import annotations

import json
import logging

import numpy as np
import pandas as pd

from . import config, data, markets, model

log = logging.getLogger(__name__)


def blend(model_p: dict, market_p: dict | None, w_model: float) -> dict:
    """Blend 1X2 probabilities in log space (geometric pooling)."""
    if market_p is None:
        return {k: model_p[k] for k in ("1", "X", "2")}
    keys = ("1", "X", "2")
    logs = np.array([w_model * np.log(model_p[k]) + (1 - w_model) * np.log(market_p[k]) for k in keys])
    p = np.exp(logs - logs.max())
    p /= p.sum()
    return dict(zip(keys, p))


def run(leagues: list[str] | None = None, start: str = "2024-08-01", end: str | None = None,
        step_days: int = 14) -> pd.DataFrame:
    leagues = leagues or [c for c, lg in config.LEAGUES.items() if lg.kind != "uefa"]
    results = data.load_results(leagues)
    start_ts = pd.Timestamp(start, tz="UTC")
    end_ts = pd.Timestamp(end, tz="UTC") if end else results["kickoff"].max()
    rows = []
    t = start_ts
    while t < end_ts:
        nxt = t + pd.Timedelta(days=step_days)
        models = model.fit_all(results, leagues, as_of=t)
        window = results[(results["kickoff"] >= t) & (results["kickoff"] < nxt)]
        for _, r in window.iterrows():
            lm = models.get(r["league"])
            if lm is None:
                continue
            sm = lm.score_matrix(r["home"], r["away"])
            if sm is None:
                continue
            p = markets.market_probs(sm)
            rows.append({
                "league": r["league"], "kickoff": r["kickoff"], "home": r["home"], "away": r["away"],
                "hg": r["hg"], "ag": r["ag"], "quality": lm.data_quality(r["home"], r["away"]),
                **{f"p_{k}": v for k, v in p.items()},
                "odds_h": r["odds_h"], "odds_d": r["odds_d"], "odds_a": r["odds_a"],
                "odds_o25": r["odds_o25"], "odds_u25": r["odds_u25"],
            })
        t = nxt
    return pd.DataFrame(rows)


def outcome(market: str, hg: float, ag: float) -> bool:
    if market in markets.COMBO_MARKETS:
        return bool(markets.combo_hits(market, hg, ag))
    tot = hg + ag
    return {
        "1": hg > ag, "X": hg == ag, "2": hg < ag,
        "1X": hg >= ag, "X2": hg <= ag, "12": hg != ag,
        "O0.5": tot > 0.5, "O1.5": tot > 1.5, "U1.5": tot < 1.5,
        "O2.5": tot > 2.5, "U2.5": tot < 2.5, "O3.5": tot > 3.5, "U3.5": tot < 3.5,
        "BTTS": hg > 0 and ag > 0, "NG": not (hg > 0 and ag > 0),
        "H0.5": hg > 0, "A0.5": ag > 0,
    }[market]


def evaluate(bt: pd.DataFrame) -> dict:
    res = np.where(bt["hg"] > bt["ag"], "1", np.where(bt["hg"] == bt["ag"], "X", "2"))
    out: dict = {"matches": int(len(bt))}

    # 1X2 log loss: model vs market vs blends.
    has_odds = bt[["odds_h", "odds_d", "odds_a"]].notna().all(axis=1)
    sub = bt[has_odds]
    sub_res = res[has_odds.to_numpy()]
    scores = {}
    for w in (1.0, 0.0):  # the model alone, and bookmaker prices alone as a yardstick
        ll = []
        hit = []
        for (_, r), y in zip(sub.iterrows(), sub_res):
            mp = {"1": r["p_1"], "X": r["p_X"], "2": r["p_2"]}
            kp = markets.implied_probs(r)
            bp = blend(mp, kp, w)
            ll.append(-np.log(max(bp[y], 1e-9)))
            hit.append(max(bp, key=bp.get) == y)
        scores[f"model_weight_{w}"] = {"log_loss": round(float(np.mean(ll)), 4),
                                       "accuracy": round(float(np.mean(hit)), 4)}
    out["1x2"] = scores

    # Calibration of the goal markets the safe picks rely on.
    calib = {}
    for mk in ("O0.5", "O1.5", "1X", "X2", "H0.5", "U3.5"):
        p = bt[f"p_{mk}"].to_numpy()
        y = np.array([outcome(mk, h, a) for h, a in zip(bt["hg"], bt["ag"])])
        bands = {}
        for lo, hi in ((0.70, 0.80), (0.80, 0.85), (0.85, 0.90), (0.90, 0.95), (0.95, 1.01)):
            sel = (p >= lo) & (p < hi)
            if sel.sum() >= 20:
                bands[f"{lo:.2f}-{min(hi, 1):.2f}"] = {
                    "n": int(sel.sum()), "predicted": round(float(p[sel].mean()), 3),
                    "actual": round(float(y[sel].mean()), 3)}
        calib[mk] = bands
    out["calibration"] = calib

    # Value bets on real prices (1X2 and O/U 2.5), flat 1-unit stakes.
    value = []
    for _, r in bt.iterrows():
        for mk, col in (("1", "odds_h"), ("X", "odds_d"), ("2", "odds_a"),
                        ("O2.5", "odds_o25"), ("U2.5", "odds_u25")):
            o = r[col]
            if not (isinstance(o, float) and o > 1):
                continue
            pm = r[f"p_{mk}"]
            edge = pm * o - 1
            if edge >= config.VALUE_MIN_EDGE and pm >= config.VALUE_MIN_PROB:
                won = outcome(mk, r["hg"], r["ag"])
                value.append({"market": mk, "edge": edge, "odds": o, "won": won,
                              "profit": (o - 1) if won else -1.0})
    v = pd.DataFrame(value)
    if not v.empty:
        out["value_bets"] = {
            "bets": int(len(v)), "hit_rate": round(float(v["won"].mean()), 3),
            "avg_odds": round(float(v["odds"].mean()), 2),
            "roi": round(float(v["profit"].sum() / len(v)), 4),
            "by_market": {mk: {"bets": int(len(g)), "roi": round(float(g["profit"].mean()), 4)}
                          for mk, g in v.groupby("market")},
        }
    return out


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    bt = run()
    bt.to_csv(config.DATA_DIR / "backtest.csv", index=False)
    print(json.dumps(evaluate(bt), indent=2))
