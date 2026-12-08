"""Anytime goalscorer chances, from football-data.org's free season scorer lists.

For each player in a league's scorer list:
    share   = his league goals / his team's league goals this season (lightly shrunk)
    plays   = matches he has played / matches his team has played  (chance he features)
    P(scores) = plays x (1 - exp(-share x team's expected goals in this match))

For a bet builder ("team wins and player scores") the same share is applied inside the
score grid: if his team scores k goals, the chance at least one is his is 1-(1-share)^k.

Settling: the free plan has no goal-by-goal data, so a scorer pick is settled by
comparing the player's season tally before and after the match (his league tally for a
league game, his Champions League tally for a European game), when his team played
exactly one game in that competition in between (otherwise the pick is voided).

Player shots on target are not in any free feed, so they are not offered.
"""
from __future__ import annotations

import logging
import math
import os
import time

import httpx
import numpy as np
import pandas as pd

from .fdorg import COMPETITIONS, match_team

log = logging.getLogger(__name__)
API = "https://api.football-data.org/v4"
SCORER_CUT = 0.75  # bookmakers keep more margin on scorer markets than on match markets


def fetch_scorers(known_teams: dict[str, list[str]]) -> dict[str, dict]:
    """league -> {"season_start": Timestamp, "players": [ {id, name, team, goals, played, pens} ]}."""
    key = os.getenv("FOOTBALL_DATA_ORG_KEY", "").strip()
    if not key:
        return {}
    out = {}
    for comp, league in COMPETITIONS.items():
        if league not in known_teams:
            continue
        try:
            r = httpx.get(f"{API}/competitions/{comp}/scorers", params={"limit": 200},
                          headers={"X-Auth-Token": key}, timeout=30)
            if r.status_code == 429:
                time.sleep(62)
                r = httpx.get(f"{API}/competitions/{comp}/scorers", params={"limit": 200},
                              headers={"X-Auth-Token": key}, timeout=30)
            r.raise_for_status()
            d = r.json()
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("Scorers for %s failed: %s", comp, exc)
            continue
        finally:
            time.sleep(6.5)  # free plan: 10 requests a minute
        players = []
        for s in d.get("scorers", []):
            team = match_team(s.get("team") or {}, known_teams[league])
            if not team or not s.get("goals"):
                continue
            players.append({"id": s["player"]["id"], "name": s["player"]["name"], "team": team,
                            "goals": int(s["goals"]), "played": int(s.get("playedMatches") or 0),
                            "pens": int(s.get("penalties") or 0)})
        start = pd.Timestamp((d.get("season") or {}).get("startDate") or "2000-01-01", tz="UTC")
        out[league] = {"season_start": start, "players": players}
    log.info("Scorer lists: %s", {lg: len(v["players"]) for lg, v in out.items()})
    return out


def fetch_cl_tally() -> dict[int, int]:
    """Champions League goals per player this season (to settle European scorer picks)."""
    key = os.getenv("FOOTBALL_DATA_ORG_KEY", "").strip()
    if not key:
        return {}
    try:
        r = httpx.get(f"{API}/competitions/CL/scorers", params={"limit": 300},
                      headers={"X-Auth-Token": key}, timeout=30)
        r.raise_for_status()
        return {s["player"]["id"]: int(s.get("goals") or 0) for s in r.json().get("scorers", [])}
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("Champions League scorers failed: %s", exc)
        return {}
    finally:
        time.sleep(6.5)


def team_season(results: pd.DataFrame, league: str, start: pd.Timestamp) -> dict[str, tuple[int, int]]:
    """team -> (league goals, league matches) since the season started."""
    df = results[(results["league"] == league) & (results["kickoff"] >= start)]
    stats: dict[str, list[int]] = {}
    for _, r in df.iterrows():
        for team, gf in ((r["home"], r["hg"]), (r["away"], r["ag"])):
            s = stats.setdefault(team, [0, 0])
            s[0] += int(gf)
            s[1] += 1
    return {t: (g, m) for t, (g, m) in stats.items()}


class ScorerModel:
    def __init__(self, scorers: dict[str, dict], results: pd.DataFrame):
        self.by_team: dict[tuple[str, str], list[dict]] = {}
        for league, info in scorers.items():
            season = team_season(results, league, info["season_start"])
            for pl in info["players"]:
                goals_t, matches_t = season.get(pl["team"], (0, 0))
                if matches_t < 3 or goals_t <= 0:
                    continue
                # Shrink the share a little toward a typical squad spread for small samples.
                share = (pl["goals"] + 0.5) / (goals_t + 3.0)
                plays = min(0.95, pl["played"] / matches_t) if matches_t else 0.5
                self.by_team.setdefault((league, pl["team"]), []).append(
                    {**pl, "share": min(share, 0.6), "plays": plays, "team_goals": goals_t,
                     "team_matches": matches_t})

    def players(self, league: str, team: str) -> list[dict]:
        return self.by_team.get((league, team), [])


def anytime_prob(pl: dict, team_xg: float) -> float:
    return pl["plays"] * (1 - math.exp(-pl["share"] * team_xg))


def builder_prob(pl: dict, sm: np.ndarray, side: str) -> float:
    """P(player's team wins AND he scores), from the score grid."""
    n = sm.shape[0]
    total = 0.0
    for i in range(n):
        for j in range(n):
            mine, theirs = (i, j) if side == "home" else (j, i)
            if mine > theirs:
                total += sm[i, j] * (1 - (1 - pl["share"]) ** mine)
    return pl["plays"] * total


def est_odds(p: float) -> float:
    return round(1 + (1 / p - 1) * SCORER_CUT, 2) if p > 0 else 0.0
