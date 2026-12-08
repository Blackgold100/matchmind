"""Second fixture source: football-data.org (free plan, needs FOOTBALL_DATA_ORG_KEY).

football-data.co.uk only publishes upcoming games on Tuesday and Friday afternoons.
football-data.org lists fixtures weeks ahead for the big leagues, so it fills the gap.
It has no odds: games found only here are predicted by the model alone until
football-data.co.uk adds them with odds (its row then replaces this one).

Team names differ between the two sources ("Manchester United FC" vs "Man United"),
so each name is matched to the team list the model already knows for that league.
"""
from __future__ import annotations

import difflib
import logging
import os
import re
import unicodedata
from datetime import datetime, timedelta, timezone

import httpx
import numpy as np
import pandas as pd

from .data import COLUMNS

log = logging.getLogger(__name__)
API = "https://api.football-data.org/v4/matches"

# football-data.org competition code -> football-data.co.uk league code.
# The Champions League is left out: its teams come from different leagues, and the
# model rates teams only against their own league.
COMPETITIONS = {"PL": "E0", "ELC": "E1", "BL1": "D1", "SA": "I1", "PD": "SP1",
                "FL1": "F1", "DED": "N1", "PPL": "P1", "BSA": "BRA"}

# Names the automatic matching can't work out (football-data.org short name -> co.uk name).
ALIASES = {
    "man united": "Man United", "man city": "Man City", "manchester united": "Man United",
    "manchester city": "Man City", "nottingham": "Nott'm Forest", "nottingham forest": "Nott'm Forest",
    "wolverhampton": "Wolves", "brighton hove": "Brighton", "tottenham": "Tottenham",
    "sheffield wednesday": "Sheffield Weds", "sheffield utd": "Sheffield United",
    "qpr": "QPR", "west brom": "West Brom", "west bromwich albion": "West Brom",
    "leverkusen": "Leverkusen", "bayer leverkusen": "Leverkusen", "bayern": "Bayern Munich",
    "bayern munchen": "Bayern Munich", "dortmund": "Dortmund", "borussia dortmund": "Dortmund",
    "m gladbach": "M'gladbach", "monchengladbach": "M'gladbach", "borussia monchengladbach": "M'gladbach",
    "frankfurt": "Ein Frankfurt", "eintracht frankfurt": "Ein Frankfurt", "koln": "FC Koln",
    "1 fc koln": "FC Koln", "mainz": "Mainz", "hamburger sv": "Hamburg", "st pauli": "St Pauli",
    "heidenheim": "Heidenheim", "union berlin": "Union Berlin", "inter": "Inter", "milan": "Milan",
    "ac milan": "Milan", "roma": "Roma", "as roma": "Roma", "verona": "Verona", "hellas verona": "Verona",
    "atleti": "Ath Madrid", "atletico madrid": "Ath Madrid", "athletic": "Ath Bilbao",
    "athletic club": "Ath Bilbao", "barca": "Barcelona", "betis": "Betis", "real betis": "Betis",
    "celta": "Celta", "celta vigo": "Celta", "espanyol": "Espanol", "rayo vallecano": "Vallecano",
    "real sociedad": "Sociedad", "alaves": "Alaves", "deportivo alaves": "Alaves", "oviedo": "Oviedo",
    "psg": "Paris SG", "paris saint germain": "Paris SG", "marseille": "Marseille", "lyon": "Lyon",
    "olympique lyon": "Lyon", "saint etienne": "St Etienne", "sporting cp": "Sp Lisbon",
    "sporting": "Sp Lisbon", "sporting lisbon": "Sp Lisbon", "porto": "Porto", "fc porto": "Porto",
    "braga": "Sp Braga", "sc braga": "Sp Braga", "guimaraes": "Guimaraes", "vitoria sc": "Guimaraes",
    "psv": "PSV Eindhoven", "az": "AZ Alkmaar", "az alkmaar": "AZ Alkmaar", "nec": "Nijmegen",
    "nec nijmegen": "Nijmegen", "go ahead eagles": "Go Ahead Eagles", "sittard": "For Sittard",
    "fortuna sittard": "For Sittard", "twente": "Twente", "ajax": "Ajax", "feyenoord": "Feyenoord",
    "stade rennais": "Rennes", "rennes": "Rennes", "vitoria": "Guimaraes",
}

_DROP = re.compile(r"\b(fc|cf|afc|sc|ac|as|ssc|ss|us|cd|ud|rcd|sd|sv|vfb|vfl|tsg|bv|fk|sk|"
                   r"club|de|calcio|1899|1846|1848|1910|1913|04|05|1907|07|09)\b")


def _norm(name: str) -> str:
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    s = _DROP.sub(" ", s)
    return re.sub(r"\s+", " ", s).strip()


def match_team(team: dict, known: list[str]) -> str | None:
    """football-data.org team -> the co.uk name the model uses, or None."""
    by_norm = {_norm(k): k for k in known}
    for raw in (team.get("shortName") or "", team.get("name") or ""):
        n = _norm(raw)
        if not n:
            continue
        alias = ALIASES.get(n) or ALIASES.get(raw.lower().strip())
        if alias and alias in known:
            return alias
        if n in by_norm:
            return by_norm[n]
    for raw in (team.get("shortName") or "", team.get("name") or ""):
        n = _norm(raw)
        # One name contains the other ("Brighton Hove" ~ "Brighton").
        hits = [k for nk, k in by_norm.items() if nk and (nk in n.split() or n in nk or nk in n)]
        if len(hits) == 1:
            return hits[0]
        close = difflib.get_close_matches(n, list(by_norm), n=1, cutoff=0.82)
        if close:
            return by_norm[close[0]]
    return None


def load_fixtures(known_teams: dict[str, list[str]], days: int = 10) -> pd.DataFrame:
    """Upcoming league games from football-data.org, in the standard column layout."""
    key = os.getenv("FOOTBALL_DATA_ORG_KEY", "").strip()
    if not key:
        return pd.DataFrame(columns=COLUMNS)
    today = datetime.now(timezone.utc).date()
    params = {"competitions": ",".join(COMPETITIONS), "dateFrom": today.isoformat(),
              "dateTo": (today + timedelta(days=days)).isoformat()}
    try:
        resp = httpx.get(API, params=params, headers={"X-Auth-Token": key}, timeout=30)
        resp.raise_for_status()
        matches = resp.json().get("matches", [])
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("football-data.org request failed: %s", exc)
        return pd.DataFrame(columns=COLUMNS)

    rows, unmatched = [], set()
    for m in matches:
        league = COMPETITIONS.get(m.get("competition", {}).get("code"))
        if not league or m.get("status") not in ("SCHEDULED", "TIMED"):
            continue
        known = known_teams.get(league, [])
        home = match_team(m["homeTeam"], known)
        away = match_team(m["awayTeam"], known)
        if not home or not away:
            for t, ok in ((m["homeTeam"], home), (m["awayTeam"], away)):
                if not ok:
                    unmatched.add(f"{league}: {t.get('shortName') or t.get('name')}")
            continue
        rows.append({"league": league, "season": "", "kickoff": pd.Timestamp(m["utcDate"]),
                     "home": home, "away": away})
    if unmatched:
        log.warning("football-data.org teams not matched (add to ALIASES): %s", sorted(unmatched))
    if not rows:
        return pd.DataFrame(columns=COLUMNS)
    df = pd.DataFrame(rows)
    for col in COLUMNS:
        if col not in df.columns:
            df[col] = np.nan
    df["kickoff"] = pd.to_datetime(df["kickoff"], utc=True)
    log.info("football-data.org: %d fixtures", len(df))
    return df[COLUMNS]


def load_recent_results(known_teams: dict[str, list[str]], days: int = 4) -> pd.DataFrame:
    """Finished league games from the last few days, so picks settle within hours.

    football-data.co.uk adds results only a couple of times a week; football-data.org
    has them shortly after full time for the leagues its free plan covers.
    """
    key = os.getenv("FOOTBALL_DATA_ORG_KEY", "").strip()
    if not key:
        return pd.DataFrame(columns=COLUMNS)
    today = datetime.now(timezone.utc).date()
    params = {"competitions": ",".join(COMPETITIONS), "status": "FINISHED",
              "dateFrom": (today - timedelta(days=days)).isoformat(), "dateTo": today.isoformat()}
    try:
        resp = httpx.get(API, params=params, headers={"X-Auth-Token": key}, timeout=30)
        resp.raise_for_status()
        matches = resp.json().get("matches", [])
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("football-data.org results request failed: %s", exc)
        return pd.DataFrame(columns=COLUMNS)
    rows = []
    for m in matches:
        league = COMPETITIONS.get(m.get("competition", {}).get("code"))
        ft = (m.get("score") or {}).get("fullTime") or {}
        if not league or ft.get("home") is None:
            continue
        home = match_team(m["homeTeam"], known_teams.get(league, []))
        away = match_team(m["awayTeam"], known_teams.get(league, []))
        if home and away:
            rows.append({"league": league, "season": "", "kickoff": pd.Timestamp(m["utcDate"]),
                         "home": home, "away": away, "hg": float(ft["home"]), "ag": float(ft["away"])})
    if not rows:
        return pd.DataFrame(columns=COLUMNS)
    df = pd.DataFrame(rows)
    for col in COLUMNS:
        if col not in df.columns:
            df[col] = np.nan
    df["kickoff"] = pd.to_datetime(df["kickoff"], utc=True)
    log.info("football-data.org: %d recent results", len(df))
    return df[COLUMNS]


def merge(primary: pd.DataFrame, extra: pd.DataFrame) -> pd.DataFrame:
    """Add football-data.org games that football-data.co.uk doesn't list yet."""
    if extra.empty:
        return primary
    if primary.empty:
        return extra.sort_values("kickoff").reset_index(drop=True)
    have = set()
    for _, r in primary.iterrows():
        have.add((r["league"], r["home"], r["away"], r["kickoff"].date()))
    keep = []
    for _, r in extra.iterrows():
        d = r["kickoff"].date()
        dup = any((r["league"], r["home"], r["away"], d + timedelta(days=k)) in have for k in (-1, 0, 1))
        keep.append(not dup)
    out = pd.concat([primary, extra[keep]], ignore_index=True)
    return out.sort_values("kickoff").reset_index(drop=True)
