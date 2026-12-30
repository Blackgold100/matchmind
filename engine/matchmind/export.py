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


LEG_KEYS = ("match_id", "league", "home", "away", "kickoff", "market", "short", "prob", "odds",
            "odds_real", "label")
SCORER_KEYS = ("player_id", "player", "team", "side", "goals_before", "scorer_league", "scorer_team")


def _leg_key(list_name: str, leg: dict) -> str:
    return f"{list_name}|{leg['match_id']}|{leg['market']}"


def _log_legs(log_rows: dict, list_name: str, legs: list[dict]) -> None:
    now = datetime.now(timezone.utc).isoformat()
    for leg in legs:
        key = _leg_key(list_name, leg)
        if key not in log_rows:
            log_rows[key] = {"list": list_name, "created": now, "result": None, "score": None,
                             **{k: leg.get(k) for k in LEG_KEYS + SCORER_KEYS if k in leg}}


def _team_games(results: pd.DataFrame, league: str, team: str, after, before) -> int:
    df = results[(results["league"] == league) & ((results["home"] == team) | (results["away"] == team))]
    return int(((df["kickoff"] > after) & (df["kickoff"] <= before)).sum())


def _settle(log_rows: dict, results: pd.DataFrame, tally: dict[int, int],
            cl_tally: dict[int, int] | None = None) -> int:
    """Mark legs won/lost. Scorer legs use the player's season tally before and after."""
    now = datetime.now(timezone.utc)
    # Every source only lists a result once the game is finished, so a short wait is enough.
    cutoff = now - timedelta(minutes=100)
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
            if (now - ko.to_pydatetime()).days > 7:
                row["result"] = "void"  # result never arrived (postponed?)
                n += 1
            continue
        hg, ag = float(m.iloc[0]["hg"]), float(m.iloc[0]["ag"])
        row["score"] = f"{int(hg)}-{int(ag)}"
        market = row["market"]
        if market.startswith(("SC:", "BB:")):
            team_won = (hg > ag) if row.get("side") == "home" else (ag > hg)
            team_goals = hg if row.get("side") == "home" else ag
            if market.startswith("BB:") and not team_won:
                row["result"] = False
            elif team_goals == 0:
                row["result"] = False  # his team didn't score, so neither did he
            else:
                pid = row.get("player_id")
                # League games use the league tally; European games the Champions League one.
                # A player with no European goals yet isn't on that list, so he counts as 0.
                book = (cl_tally or {}) if row["league"] == "CL" else tally
                now_goals = book.get(pid, 0 if row["league"] == "CL" and book else None)
                games = _team_games(results, row["league"], row["team"],
                                    pd.Timestamp(row["created"]), pd.Timestamp(now))
                if now_goals is None or not book:
                    if (now - ko.to_pydatetime()).days > 7:
                        row["result"] = "void"
                    else:
                        continue
                elif now_goals > (row.get("goals_before") or 0) and games == 1:
                    row["result"] = True
                elif now_goals == (row.get("goals_before") or 0):
                    row["result"] = False
                else:
                    row["result"] = "void"  # scored, but his team also played another game since
        else:
            row["result"] = bool(outcome(market, hg, ag))
        n += 1
    return n


def _log_slip(slips: dict, name: str, acca: dict, leg_list: str) -> None:
    """One slip per kind per day (the first one shown that day is the one that counts)."""
    legs = acca.get("legs") or []
    if not legs:
        return
    day = min(pd.Timestamp(l["kickoff"]) for l in legs).tz_convert(config.TIMEZONE).strftime("%Y-%m-%d")
    key = f"{name}|{day}"
    if key in slips:
        return
    slips[key] = {"name": name, "day": day, "created": datetime.now(timezone.utc).isoformat(),
                  "legs": [_leg_key(leg_list, l) for l in legs], "odds": acca["combined_odds"],
                  "prob": acca["combined_prob"], "all_odds_real": acca["all_odds_real"], "result": None}


def _settle_slips(slips: dict, rows: dict) -> None:
    for s in slips.values():
        if s["result"] is not None:
            continue
        results = [rows.get(k, {}).get("result") for k in s["legs"]]
        if any(r is False for r in results):
            s["result"] = False
        elif all(r is True for r in results):
            s["result"] = True
        elif all(r is not None for r in results):
            s["result"] = "void"


def _results(slips: dict, rows: dict) -> dict:
    ordered = sorted(slips.values(), key=lambda s: (s["day"], s["name"]), reverse=True)
    summary = {}
    for s in ordered:
        if s["result"] not in (True, False):
            continue
        t = summary.setdefault(s["name"], {"slips": 0, "won": 0, "profit": 0.0, "expected": 0.0})
        t["slips"] += 1
        t["won"] += int(s["result"])
        t["profit"] += (s["odds"] - 1) if s["result"] else -1
        t["expected"] += s["prob"]
    for t in summary.values():
        t["hit_rate"] = round(t["won"] / t["slips"], 3)
        t["expected"] = round(t["expected"] / t["slips"], 3)
        t["profit_per_1000"] = int(round(t.pop("profit") / t["slips"] * 1000))
    recent = []
    for s in ordered[:120]:
        legs = []
        for k in s["legs"]:
            r = rows.get(k)
            if r:
                legs.append({k2: r.get(k2) for k2 in ("home", "away", "market", "short", "label", "prob",
                                                       "odds", "odds_real", "result", "score", "player", "team", "side",
                                                       "kickoff", "league")})
        won = sum(1 for l in legs if l["result"] is True)
        lost = sum(1 for l in legs if l["result"] is False)
        void = sum(1 for l in legs if l["result"] == "void")
        recent.append({**{k: s[k] for k in ("name", "day", "odds", "prob", "all_odds_real", "result")},
                       "legs": legs, "progress": {"won": won, "lost": lost, "void": void,
                                                  "to_play": len(legs) - won - lost - void}})
    return {"summary": summary, "slips": recent,
            "updated_at": datetime.now(timezone.utc).isoformat()}


def _track(log_rows: dict) -> dict:
    settled = [r for r in log_rows.values() if r["result"] in (True, False)]
    lists = {}
    for name in ("best", "super_acca", "safest", "rollover", "value", "win_combo", "scorer_combo",
                 "builder", "uefa_acca", "scorers", "odds2", "odds3", "long5", "long10"):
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
    # Goalscorer picks: settled ones plus those still waiting, newest first.
    scorer_rows = [r for r in log_rows.values() if r["list"] in ("scorers", "scorer_combo", "builder")]
    seen, scorers = set(), []
    for r in sorted(scorer_rows, key=lambda r: r["kickoff"], reverse=True):
        key = (r["match_id"], r["market"])
        if key not in seen:
            seen.add(key)
            scorers.append(r)
    return {"lists": lists, "recent": recent, "scorers": scorers[:60]}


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
    # Every slip uses one day's games, except the long shots, which mix separate days.
    todays = engine.today(config.DEFAULT_LEAGUES)
    week = engine.upcoming(config.DEFAULT_LEAGUES, days=config.LONG_SHOT_DAYS)
    longs = {k: picks.long_shot(week, k) for k in config.LONG_SHOTS}
    _log_legs(rows, "best", [p.best_pick for p in soon if p.best_pick])
    _log_legs(rows, "value", [v for p in soon for v in p.value])
    _log_legs(rows, "super_acca", picks.super_acca(todays)["legs"])
    _log_legs(rows, "safest", picks.safest_acca(todays)["legs"])
    ro = picks.rollover(todays)["slips"]
    _log_legs(rows, "rollover", ro[0]["legs"] if ro else [])
    for k, acca in longs.items():
        _log_legs(rows, f"long{k}", acca["legs"])
    wc = picks.win_combo(todays)["slips"]
    sc = picks.scorer_combo(todays)["slips"]
    targets = {t: picks.target_slip(todays, t)["slips"] for t in config.TARGETS}
    for t, found in targets.items():
        _log_legs(rows, f"odds{t}", found[0]["legs"] if found else [])
    _log_legs(rows, "win_combo", wc[0]["legs"] if wc else [])
    _log_legs(rows, "scorer_combo", sc[0]["legs"] if sc else [])
    _log_legs(rows, "builder", picks.top_builders(todays, 3))
    _log_legs(rows, "scorers", picks.top_scorers(todays, 10))
    uefa_acca = picks._acca(sorted((p.best_pick for p in engine.upcoming(["CL"], days=3)
                                    if p.best_pick and p.quality >= 0.4), key=lambda l: -l["prob"])[:4],
                            "UEFA Acca")
    _log_legs(rows, "uefa_acca", uefa_acca["legs"])
    # Results from all sources: football-data.co.uk, plus football-data.org's same-day
    # league and Champions League results so slips update within hours of full time.
    settle_from = pd.concat([f for f in (engine.results, engine.recent_results, engine.uefa_results)
                             if not f.empty], ignore_index=True)
    settled = _settle(rows, settle_from, engine.scorer_tally, engine.cl_tally)

    # Whole slips: won only if every leg won.
    slips = {f"{x['name']}|{x['day']}": x for x in _read("slips_log.json", [])}
    sa = picks.super_acca(todays)
    _log_slip(slips, "Super Acca", sa, "super_acca")
    _log_slip(slips, "Safest Acca", picks.safest_acca(todays), "safest")
    for k, acca in longs.items():
        _log_slip(slips, acca["name"], acca, f"long{k}")
    if ro:
        _log_slip(slips, "Rollover", ro[0], "rollover")
    if wc:
        _log_slip(slips, "Win combo", wc[0], "win_combo")
    for t, found in targets.items():
        if found:
            _log_slip(slips, config.TARGETS[t]["name"], found[0], f"odds{t}")
    if sc:
        _log_slip(slips, "Scorer combo", sc[0], "scorer_combo")
    _log_slip(slips, "UEFA Acca", uefa_acca, "uefa_acca")
    _settle_slips(slips, rows)
    _write("slips_log.json", sorted(slips.values(), key=lambda x: x["day"], reverse=True)[:2000])
    _write("results.json", _results(slips, rows))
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
        "combos": {"win": {"odds": list(config.WIN_COMBO_ODDS), "legs": list(config.WIN_COMBO_LEGS),
                           "min_prob": config.WIN_COMBO_MIN_PROB},
                   "scorer": {"odds": list(config.SCORER_COMBO_ODDS), "legs": list(config.SCORER_COMBO_LEGS),
                              "min_prob": config.SCORER_MIN_PROB},
                   "targets": config.TARGETS, "long_shots": config.LONG_SHOTS, "long_shot_days": config.LONG_SHOT_DAYS},
        "thresholds": {"super_acca": config.SUPER_ACCA_MIN_PROB, "safest": config.SAFE_ACCA_MIN_PROB,
                       "rollover": config.ROLLOVER_MIN_PROB,
                       "rollover_odds": list(config.ROLLOVER_ODDS), "rollover_legs": list(config.ROLLOVER_LEGS), "value_edge": config.VALUE_MIN_EDGE,
                       "min_pick_odds": config.MIN_PICK_ODDS},
    })
    log.info("Exported %d predictions; settled %d picks", len(out), settled)
