"""UEFA Picks: Champions League predictions across leagues.

The domestic models rate each team only against its own league, so a 0.3 attack
rating in Denmark and in England mean very different things. This module learns how
strong each league is from real Champions League results (last two seasons plus this
one, from football-data.org) and puts every team on one scale:

    home goals ~ Poisson(exp(B + H + attack[home] + league_att[home league]
                                    + defence[away] + league_def[away league]))

attack/defence come from the domestic models; B, H and the league offsets are fitted on
Champions League games, pulled toward a sensible prior so a league with few games
can't swing wildly. Teams from leagues the free data doesn't cover (Azerbaijan,
Czechia, Croatia...) get one rating per country from their European results alone and
are marked "limited data", which keeps them out of the accas.

The Europa League is not in football-data.org's free plan, so only the Champions
League is covered.
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import datetime, timezone

import httpx
import numpy as np
import pandas as pd
from scipy.optimize import minimize
from scipy.special import gammaln

from . import config, model
from .fdorg import match_team

log = logging.getLogger(__name__)
API = "https://api.football-data.org/v4"
COMP = "CL"
RHO = -0.05

COUNTRY_LEAGUE = {
    "England": "E0", "Germany": "D1", "Italy": "I1", "Spain": "SP1", "France": "F1",
    "Netherlands": "N1", "Belgium": "B1", "Portugal": "P1", "Turkey": "T1", "Greece": "G1",
    "Scotland": "SC0", "Austria": "AUT", "Denmark": "DNK", "Norway": "NOR", "Sweden": "SWE",
    "Switzerland": "SWZ", "Poland": "POL", "Romania": "ROU",
    "Monaco": "F1",  # AS Monaco plays in Ligue 1
}
# Prior league strength (log scale, England = 0), roughly in line with UEFA's country
# ranking. The fit starts here and moves only as far as the European results justify.
PRIOR = {"E0": 0.0, "SP1": -0.05, "I1": -0.1, "D1": -0.1, "F1": -0.2, "P1": -0.25,
         "N1": -0.3, "B1": -0.35, "T1": -0.4, "SC0": -0.45, "AUT": -0.45, "G1": -0.45,
         "SWZ": -0.5, "DNK": -0.5, "NOR": -0.5, "POL": -0.6, "SWE": -0.6, "ROU": -0.6}
OTHER_PRIOR = -0.65
PRIOR_WEIGHT = 8.0


# ------------------------------------------------------------------ fetching
def _get(path: str, key: str, cache_name: str | None = None) -> dict | None:
    cache = config.CACHE_DIR / cache_name if cache_name else None
    if cache and cache.exists():
        return json.loads(cache.read_text())
    for attempt in range(2):
        try:
            r = httpx.get(f"{API}/{path}", headers={"X-Auth-Token": key}, timeout=30)
            if r.status_code == 429:
                time.sleep(62)
                continue
            r.raise_for_status()
            data = r.json()
            if cache:
                config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
                cache.write_text(json.dumps(data))
            time.sleep(6.5)  # free plan: 10 requests a minute
            return data
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("football-data.org %s failed: %s", path, exc)
            return None
    return None


def _season_start(now: datetime) -> int:
    return now.year if now.month >= 7 else now.year - 1


def fetch(key: str) -> tuple[list[dict], dict[int, str]]:
    """All Champions League matches (3 seasons) and team id -> country."""
    now = datetime.now(timezone.utc)
    cur = _season_start(now)
    matches, country = [], {}
    for season in (cur - 2, cur - 1, cur):
        past = season < cur
        m = _get(f"competitions/{COMP}/matches?season={season}", key,
                 f"uefa_{COMP}_matches_{season}.json" if past else None)
        t = _get(f"competitions/{COMP}/teams?season={season}", key,
                 f"uefa_{COMP}_teams_{season}.json" if past else None)
        if m:
            for x in m.get("matches", []):
                x["_season"] = season
                matches.append(x)
        if t:
            for team in t.get("teams", []):
                country[team["id"]] = (team.get("area") or {}).get("name", "")
    return matches, country


# ------------------------------------------------------------------ the model
class UefaModel:
    def __init__(self, base, home, off_att, off_def, ratings, team_league, quality, country=None):
        self.country = country or {}                     # team id -> country name
        self.base, self.home = base, home
        self.off_att, self.off_def = off_att, off_def    # group -> offset
        self.ratings = ratings                           # team id -> (attack, defence)
        self.team_league = team_league                   # team id -> group (league code or "XX:Country")
        self.quality = quality                           # team id -> 0..1

    def expected_goals(self, h: int, a: int, neutral: bool = False) -> tuple[float, float] | None:
        if h not in self.team_league or a not in self.team_league:
            return None
        gh, ga = self.team_league[h], self.team_league[a]
        ah, dh = self.ratings.get(h, (0.0, 0.0))
        aa, da = self.ratings.get(a, (0.0, 0.0))
        home = 0.0 if neutral else self.home
        lam = np.exp(self.base + home + ah + self.off_att.get(gh, 0) + da + self.off_def.get(ga, 0))
        mu = np.exp(self.base + aa + self.off_att.get(ga, 0) + dh + self.off_def.get(gh, 0))
        return float(lam), float(mu)


def _domestic(results: pd.DataFrame, as_of: pd.Timestamp, leagues: set[str]) -> dict[str, model.LeagueModel]:
    return {lg: m for lg in leagues if (m := model.fit_league(results, lg, as_of)) is not None}


def _team_group(team: dict, country_of: dict[int, str], domestic: dict[str, model.LeagueModel]):
    """(group, attack, defence, quality) for a Champions League team."""
    c = country_of.get(team["id"], "")
    lg = COUNTRY_LEAGUE.get(c)
    if lg and lg in domestic:
        dm = domestic[lg]
        name = match_team(team, dm.teams)
        if name:
            i = dm.index(name)
            q = min(1.0, dm.team_matches.get(name, 0) / 20.0)
            return lg, float(dm.attack[i]), float(dm.defence[i]), q, name
    return f"XX:{c or 'Unknown'}", 0.0, 0.0, 0.3, None


def fit(matches: list[dict], country_of: dict[int, str], results: pd.DataFrame,
        upto: pd.Timestamp | None = None) -> UefaModel | None:
    leagues = set(COUNTRY_LEAGUE.values()) & set(config.LEAGUES)
    played = [m for m in matches if m.get("status") == "FINISHED"
              and m.get("score", {}).get("fullTime", {}).get("home") is not None
              and (upto is None or pd.Timestamp(m["utcDate"]) < upto)]
    if len(played) < 60:
        log.warning("Only %d Champions League results; UEFA picks skipped", len(played))
        return None

    # Domestic ratings as they stood at the start of each season.
    rows = []
    by_season: dict[int, list[dict]] = {}
    for m in played:
        by_season.setdefault(m["_season"], []).append(m)
    for season, ms in by_season.items():
        dom = _domestic(results, pd.Timestamp(datetime(season, 9, 1), tz="UTC"), leagues)
        for m in ms:
            gh, ah, dh, _, _ = _team_group(m["homeTeam"], country_of, dom)
            ga, aa, da, _, _ = _team_group(m["awayTeam"], country_of, dom)
            ft = m["score"]["fullTime"]
            # Knockout ties can go to extra time; use the 90-minute score when given.
            rt = m["score"].get("regularTime") or ft
            rows.append((gh, ga, ah, dh, aa, da, float(rt["home"]), float(rt["away"]),
                         m.get("stage") == "FINAL"))

    groups = sorted({r[0] for r in rows} | {r[1] for r in rows})
    gi = {g: i for i, g in enumerate(groups)}
    G = len(groups)
    gh = np.array([gi[r[0]] for r in rows]); ga = np.array([gi[r[1]] for r in rows])
    ah = np.array([r[2] for r in rows]); dh = np.array([r[3] for r in rows])
    aa = np.array([r[4] for r in rows]); da = np.array([r[5] for r in rows])
    hg = np.array([r[6] for r in rows]); ag = np.array([r[7] for r in rows])
    neutral = np.array([r[8] for r in rows], dtype=float)
    prior = np.array([PRIOR.get(g, OTHER_PRIOR) for g in groups])

    def nll(p):
        base, home = p[0], p[1]
        oa, od = p[2:2 + G], p[2 + G:2 + 2 * G]
        lam = np.exp(base + home * (1 - neutral) + ah + oa[gh] + da + od[ga])
        mu = np.exp(base + aa + oa[ga] + dh + od[gh])
        ll = hg * np.log(lam) - lam - gammaln(hg + 1) + ag * np.log(mu) - mu - gammaln(ag + 1)
        # Stronger league: higher attack offset, lower (better) defence offset.
        pen = PRIOR_WEIGHT * (np.sum((oa - prior) ** 2) + np.sum((od + prior) ** 2))
        return -ll.sum() + pen

    x0 = np.concatenate([[0.2, 0.2], prior, -prior])
    res = minimize(nll, x0, method="L-BFGS-B")
    p = res.x
    off_att = {g: float(p[2 + i]) for g, i in gi.items()}
    off_def = {g: float(p[2 + G + i]) for g, i in gi.items()}

    # Current ratings for every team in the competition.
    dom_now = _domestic(results, upto or pd.Timestamp.now(tz="UTC"), leagues)
    ratings, team_league, quality, domestic_name = {}, {}, {}, {}
    for m in matches:
        for t in (m["homeTeam"], m["awayTeam"]):
            if t.get("id") is None or t["id"] in team_league:
                continue
            g, a, d, q, nm = _team_group(t, country_of, dom_now)
            team_league[t["id"]], ratings[t["id"]], quality[t["id"]] = g, (a, d), q
            domestic_name[t["id"]] = nm
    log.info("UEFA model: %d games, home adv %.2f, league strength %s", len(rows), p[1],
             {g: round(off_att[g] - off_def[g], 2) for g in groups if not g.startswith("XX")})
    um = UefaModel(float(p[0]), float(p[1]), off_att, off_def, ratings, team_league, quality,
                   dict(country_of))
    um.domestic_name = domestic_name
    return um


def upcoming(matches: list[dict], um: UefaModel, days: int = 10) -> list[dict]:
    """Rows ready for picks.predict_uefa: kickoff, names, expected goals, quality."""
    now = pd.Timestamp.now(tz="UTC")
    out = []
    for m in matches:
        if m.get("status") not in ("SCHEDULED", "TIMED"):
            continue
        ko = pd.Timestamp(m["utcDate"])
        if not (now - pd.Timedelta(hours=2) <= ko <= now + pd.Timedelta(days=days)):
            continue
        h, a = m["homeTeam"], m["awayTeam"]
        if h.get("id") is None or a.get("id") is None:
            continue  # draw not made yet
        eg = um.expected_goals(h["id"], a["id"], neutral=m.get("stage") == "FINAL")
        if eg is None:
            continue
        stage = (m.get("stage") or "").replace("_", " ").title()
        out.append({"kickoff": ko, "home": h.get("shortName") or h.get("name"),
                    "away": a.get("shortName") or a.get("name"), "xg": eg, "stage": stage,
                    "quality": min(um.quality.get(h["id"], 0.3), um.quality.get(a["id"], 0.3)),
                    "home_country": um.country.get(h["id"], ""), "away_country": um.country.get(a["id"], ""),
                    # (league, domestic name) so scorer lists from the domestic leagues can be used
                    "home_key": (um.team_league[h["id"]], getattr(um, "domestic_name", {}).get(h["id"])),
                    "away_key": (um.team_league[a["id"]], getattr(um, "domestic_name", {}).get(a["id"]))})
    return out


def finished(matches: list[dict]) -> pd.DataFrame:
    """Played Champions League games in the standard layout, for settling picks."""
    rows = []
    for m in matches:
        ft = (m.get("score") or {}).get("fullTime") or {}
        if m.get("status") != "FINISHED" or ft.get("home") is None:
            continue
        rt = m["score"].get("regularTime") or ft
        rows.append({"league": COMP, "kickoff": pd.Timestamp(m["utcDate"]),
                     "home": m["homeTeam"].get("shortName") or m["homeTeam"].get("name"),
                     "away": m["awayTeam"].get("shortName") or m["awayTeam"].get("name"),
                     "hg": float(rt["home"]), "ag": float(rt["away"])})
    return pd.DataFrame(rows)


def load(results: pd.DataFrame) -> tuple[list[dict], pd.DataFrame]:
    """(upcoming Champions League rows, finished Champions League results)."""
    key = os.getenv("FOOTBALL_DATA_ORG_KEY", "").strip()
    if not key:
        return [], pd.DataFrame()
    matches, country_of = fetch(key)
    if not matches:
        return [], pd.DataFrame()
    um = fit(matches, country_of, results)
    done = finished(matches)
    if um is None:
        return [], done
    return upcoming(matches, um), done
