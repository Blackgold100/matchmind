"""Write the JSON files the website and Telegram bot read.

Runs in GitHub Actions twice a day (see .github/workflows/update.yml):
    cd engine && python -m matchmind export

Files written to /data:
    predictions.json   every upcoming match (next 10 days) with probabilities and picks
    leagues.json       league list, defaults, upcoming counts
    track.json         live track record (settled picks) + recent results
    picks_log.json     every logged pick, used to settle results on later runs
    backtest.json      results of the walk-forward model test
    meta.json          when the data was last updated
"""
from __future__ import annotations

import json
import logging
import os
import shutil
from datetime import datetime, timedelta, timezone

import pandas as pd

from . import config, picks
from .backtest import outcome

log = logging.getLogger(__name__)
KEEP_SETTLED = 3000


def _write(name: str, obj) -> None:
    config.EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    path = config.EXPORT_DIR / name
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":"), default=str))


def _read(name: str, default):
    path = config.EXPORT_DIR / name
    if path.exists():
        try:
            return json.loads(path.read_text())
        except json.JSONDecodeError:
            log.warning("Could not read %s; starting fresh", name)
    return default


def _log_legs(log_rows: dict, list_name: str, legs: list[dict]) -> None:
    now = datetime.now(timezone.utc).isoformat()
    for leg in legs:
        key = f"{list_name}|{leg['match_id']}|{leg['market']}"
        if key not in log_rows:
            log_rows[key] = {"list": list_name, "created": now, "result": None, "score": None,
                             **{k: leg[k] for k in ("match_id", "league", "home", "away", "kickoff",
                                                     "market", "short", "prob", "odds", "odds_real")}}


def _settle(log_rows: dict, results: pd.DataFrame) -> int:
    cutoff = datetime.now(timezone.utc) - timedelta(hours=3)
    n = 0
    for row in log_rows.values():
        if row["result"] is not None:
            continue
        ko = pd.Timestamp(row["kickoff"])
        if ko.to_pydatetime() > cutoff:
            continue
        m = results[(results["league"] == row["league"]) & (results["home"] == row["home"])
                    & (results["away"] == row["away"])
                    & ((results["kickoff"] - ko).abs() <= pd.Timedelta(days=2))]
        if m.empty:
            continue
        hg, ag = float(m.iloc[0]["hg"]), float(m.iloc[0]["ag"])
        row["result"] = bool(outcome(row["market"], hg, ag))
        row["score"] = f"{int(hg)}-{int(ag)}"
        n += 1
    return n


def _track(log_rows: dict) -> dict:
    settled = [r for r in log_rows.values() if r["result"] is not None]
    lists = {}
    for name in ("best", "super_acca", "safest", "rollover", "value"):
        rows = [r for r in settled if r["list"] == name]
        if not rows:
            continue
        won = sum(1 for r in rows if r["result"])
        profit = sum((r["odds"] - 1) if r["result"] else -1 for r in rows)
        lists[name] = {"picks": len(rows), "won": won, "hit_rate": round(won / len(rows), 3),
                       "expected": round(sum(r["prob"] for r in rows) / len(rows), 3),
                       "profit_per_1000": int(round(profit / len(rows) * 1000))}
    recent = sorted((r for r in settled if r["list"] == "best"), key=lambda r: r["kickoff"],
                    reverse=True)[:40]
    return {"lists": lists, "recent": recent}


def run() -> None:
    engine = picks.Engine()
    # MATCHMIND_PAST_DAYS keeps recent past fixtures (for local testing only).
    engine.refresh(include_past_days=int(os.getenv("MATCHMIND_PAST_DAYS", "0")))
    preds = engine.upcoming(days=10)

    out = []
    for p in preds:
        d = p.to_dict()
        d["local_date"] = p.local_kickoff.strftime("%Y-%m-%d")
        d["local_time"] = p.local_kickoff.strftime("%H:%M")
        d["local_day"] = p.local_kickoff.strftime("%a %d %b")
        out.append(d)
    _write("predictions.json", out)

    counts: dict[str, int] = {}
    for p in preds:
        counts[p.league] = counts.get(p.league, 0) + 1
    _write("leagues.json", {
        "default": config.DEFAULT_LEAGUES,
        "leagues": [{"code": lg.code, "name": lg.name, "country": lg.country, "flag": lg.flag,
                     "upcoming": counts.get(lg.code, 0), "modelled": lg.code in engine.models}
                    for lg in config.LEAGUES.values()],
    })

    # Pick log: everything the site shows by default gets recorded, then settled later.
    rows = {f"{r['list']}|{r['match_id']}|{r['market']}": r for r in _read("picks_log.json", [])}
    soon = engine.upcoming(days=3)
    default = engine.upcoming(config.DEFAULT_LEAGUES, days=3)
    _log_legs(rows, "best", [p.best_pick for p in soon if p.best_pick])
    _log_legs(rows, "value", [v for p in soon for v in p.value])
    _log_legs(rows, "super_acca", picks.super_acca(default)["legs"])
    _log_legs(rows, "safest", picks.safest_acca(default)["legs"])
    ro = picks.rollover(engine.today(config.DEFAULT_LEAGUES))["slips"]
    _log_legs(rows, "rollover", ro[0]["legs"] if ro else [])
    settle_from = pd.concat([engine.results, engine.uefa_results], ignore_index=True) \
        if not engine.uefa_results.empty else engine.results
    settled = _settle(rows, settle_from)
    ordered = sorted(rows.values(), key=lambda r: r["kickoff"], reverse=True)
    pending = [r for r in ordered if r["result"] is None]
    done = [r for r in ordered if r["result"] is not None][:KEEP_SETTLED]
    _write("picks_log.json", pending + done)
    _write("track.json", _track(rows))

    bt = config.DATA_DIR / "backtest_summary.json"
    if bt.exists():
        shutil.copy(bt, config.EXPORT_DIR / "backtest.json")

    _write("meta.json", {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "upcoming": len(out), "models": len(engine.models), "settled_this_run": settled,
        "source": "football-data.co.uk", "timezone": config.TIMEZONE,
        "thresholds": {"super_acca": config.SUPER_ACCA_MIN_PROB, "safest": config.SAFE_ACCA_MIN_PROB,
                       "rollover": config.ROLLOVER_MIN_PROB,
                       "rollover_odds": list(config.ROLLOVER_ODDS), "rollover_legs": list(config.ROLLOVER_LEGS), "value_edge": config.VALUE_MIN_EDGE,
                       "min_pick_odds": config.MIN_PICK_ODDS},
    })
    log.info("Exported %d predictions; settled %d picks", len(out), settled)
