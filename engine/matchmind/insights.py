"""Plain-English facts behind each prediction, from the same results the model uses.

They explain a pick and point out what could go wrong. They never change a probability:
the model already weighs all of this, and counting it twice would make it less accurate.
"""
from __future__ import annotations

import pandas as pd

from .backtest import outcome
from .markets import MARKETS

MIN_GAMES = 4


def _side(games: pd.DataFrame, team: str) -> pd.DataFrame:
    """The team's games as goals for/against and shots on target for/against, oldest first."""
    at_home = games["home"] == team
    return pd.DataFrame({
        "at_home": at_home,
        "gf": games["hg"].where(at_home, games["ag"]), "ga": games["ag"].where(at_home, games["hg"]),
        "sf": games["hst"].where(at_home, games["ast"]), "sa": games["ast"].where(at_home, games["hst"]),
        "hg": games["hg"], "ag": games["ag"], "kickoff": games["kickoff"],
    })


def _run(mask: pd.Series) -> int:
    """How many games in a row, ending with the latest, the mask holds."""
    n = 0
    for ok in mask.iloc[::-1]:
        if not ok:
            break
        n += 1
    return n


def build(results: pd.DataFrame, league: str, home: str, away: str, kickoff, pick: dict | None) -> list[dict]:
    lg = results[(results["league"] == league) & (results["kickoff"] < kickoff)]
    if lg.empty:
        return []
    season = lg[lg["season"] == lg["season"].iloc[-1]]
    out: list[dict] = []

    def add(kind: str, text: str) -> None:
        out.append({"kind": kind, "text": text})

    sides = {}
    for team, at_home, place in ((home, True, "home"), (away, False, "away")):
        games = _side(season[(season["home"] == team) | (season["away"] == team)], team)
        venue = games[games["at_home"] == at_home]
        sides[place] = venue
        if len(venue) >= MIN_GAMES:
            w, d = int((venue["gf"] > venue["ga"]).sum()), int((venue["gf"] == venue["ga"]).sum())
            add("record", f"{team} have won {w}, drawn {d} and lost {len(venue) - w - d} of {len(venue)} {place} "
                          f"league games this season, averaging {venue['gf'].mean():.1f} scored and "
                          f"{venue['ga'].mean():.1f} conceded.")
        if len(games) >= MIN_GAMES:
            unbeaten, winless = _run(games["gf"] >= games["ga"]), _run(games["gf"] <= games["ga"])
            if unbeaten >= 5:
                add("run", f"{team} are unbeaten in {unbeaten} league games.")
            elif winless >= 5:
                add("run", f"{team} have not won in {winless} league games.")
        blanks = int((venue["gf"].tail(6) == 0).sum())
        if len(venue) >= 6 and blanks >= 3:
            add("warn", f"{team} failed to score in {blanks} of their last 6 {place} league games.")
        shots = games[["sf", "sa"]].dropna().tail(10)
        if len(shots) >= 5:
            add("shots", f"{team} average {shots['sf'].mean():.1f} shots on target and allow "
                         f"{shots['sa'].mean():.1f} (last {len(shots)} league games).")
        if len(games):
            rest = (kickoff - games["kickoff"].iloc[-1]).days
            if 0 < rest <= 3:
                add("warn", f"{team} played a league game only {rest} day{'s' if rest > 1 else ''} earlier.")
    if pick and all(len(v) >= MIN_GAMES for v in sides.values()):
        hits = [(sum(outcome(pick["market"], h, a) for h, a in zip(v["hg"], v["ag"])), len(v))
                for v in (sides["home"], sides["away"])]
        text = (f"Our pick ({MARKETS[pick['market']][1].lower()}) landed in {hits[0][0]} of {hits[0][1]} {home} home games "
                f"and {hits[1][0]} of {hits[1][1]} {away} away games this season.")
        add("pick" if min(h / n for h, n in hits) >= 0.5 else "warn", text)
    return out
