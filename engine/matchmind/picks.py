"""Predictions for upcoming fixtures, plus every pick list the bot and web app show.

Probability recipe (chosen from the walk-forward backtest, see README):
  * 1X2: 25% model, 75% bookmaker market (log-space blend). Bookmaker prices are
    very sharp, and this blend scored best; the model mainly adds the goal markets.
  * Double chance: rebuilt from the blended 1X2.
  * Goal markets (over/under, both teams score, team to score): model, then corrected
    with the calibration fitted on the backtest.
"""
from __future__ import annotations

import logging
import math
import threading
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pandas as pd

from . import calibrate, config, data, fdorg, markets, model, uefa
from .backtest import blend

log = logging.getLogger(__name__)
LOCAL = ZoneInfo(config.TIMEZONE)
MODEL_WEIGHT_1X2 = 0.25
GOAL_MARKETS = ["O0.5", "U0.5", "O1.5", "U1.5", "O2.5", "U2.5", "O3.5", "U3.5",
                "BTTS", "NG", "H0.5", "A0.5"]
PROB_CAP = 0.96
BOOKIE_CUT = 0.85  # bookmakers keep ~15% of the fair "profit" part on markets the feed has no price for


@dataclass
class Prediction:
    id: str
    league: str
    kickoff: datetime
    home: str
    away: str
    xg_home: float
    xg_away: float
    probs: dict[str, float]
    odds: dict[str, float]            # real bookmaker prices (1X2, O/U 2.5) + derived double chance
    top_scores: list[tuple[str, float]]
    quality: float
    form_home: str = ""
    form_away: str = ""
    best_pick: dict | None = None
    value: list[dict] = field(default_factory=list)
    stage: str = ""  # Champions League round, e.g. "League Stage"
    home_country: str = ""
    away_country: str = ""

    @property
    def local_kickoff(self) -> datetime:
        return self.kickoff.astimezone(LOCAL)

    def price(self, market: str) -> tuple[float, bool]:
        """(odds, is_real). Estimated from the model when the feed has no price."""
        if market in self.odds:
            return self.odds[market], market in ("1", "X", "2", "O2.5", "U2.5")
        p = self.probs.get(market, 0)
        return (round(1 + (1 / p - 1) * BOOKIE_CUT, 2) if p > 0 else 0.0), False

    def leg(self, market: str) -> dict:
        odds, real = self.price(market)
        return {"match_id": self.id, "league": self.league, "home": self.home, "away": self.away,
                "kickoff": self.kickoff.isoformat(), "market": market,
                "local_day": self.local_kickoff.strftime("%a %d %b"),
                "local_time": self.local_kickoff.strftime("%H:%M"),
                "home_country": self.home_country or config.LEAGUES[self.league].country,
                "away_country": self.away_country or config.LEAGUES[self.league].country,
                "label": markets.MARKETS[market][1], "short": markets.MARKETS[market][0],
                "prob": round(self.probs[market], 4), "odds": round(odds, 2), "odds_real": real}

    def to_dict(self) -> dict:
        return {
            "id": self.id, "league": self.league, "league_name": config.LEAGUES[self.league].label,
            "kickoff": self.kickoff.isoformat(), "local_kickoff": self.local_kickoff.strftime("%a %d %b %H:%M"),
            "home": self.home, "away": self.away,
            "xg_home": round(self.xg_home, 2), "xg_away": round(self.xg_away, 2),
            "probs": {k: round(v, 4) for k, v in self.probs.items()},
            "odds": {k: round(v, 2) for k, v in self.odds.items()},
            "top_scores": [(s, round(p, 4)) for s, p in self.top_scores],
            "quality": round(self.quality, 2), "quality_label": quality_label(self.quality),
            "form_home": self.form_home, "form_away": self.form_away,
            "best_pick": self.best_pick, "value": self.value, "stage": self.stage,
            "home_country": self.home_country or config.LEAGUES[self.league].country,
            "away_country": self.away_country or config.LEAGUES[self.league].country,
        }


def quality_label(q: float) -> str:
    return "full" if q >= 0.75 else "partial" if q >= 0.4 else "limited"


def confidence(prob: float, quality: float) -> str:
    if prob >= 0.75 and quality >= 0.6:
        return "strong"
    if prob >= 0.62 and quality >= 0.4:
        return "moderate"
    return "risky"


def _form(results: pd.DataFrame, team: str, n: int = 5) -> str:
    games = results[(results["home"] == team) | (results["away"] == team)].tail(n)
    out = []
    for _, g in games.iterrows():
        mine, theirs = (g["hg"], g["ag"]) if g["home"] == team else (g["ag"], g["hg"])
        out.append("W" if mine > theirs else "D" if mine == theirs else "L")
    return "".join(out)


# ------------------------------------------------------------------ engine
class Engine:
    """Holds fitted models and current predictions; refresh() reloads everything."""

    def __init__(self):
        self.models: dict[str, model.LeagueModel] = {}
        self.results = pd.DataFrame(columns=data.COLUMNS)
        self.uefa_results = pd.DataFrame()
        self.predictions: list[Prediction] = []
        self.updated_at: datetime | None = None
        self._lock = threading.Lock()

    def refresh(self, leagues: list[str] | None = None, include_past_days: int = 0) -> None:
        leagues = leagues or list(config.LEAGUES)
        log.info("Refreshing data for %d leagues", len(leagues))
        results = data.load_results(leagues)
        fixtures = data.load_fixtures(leagues)
        models = model.fit_all(results, leagues)
        # Fill in games football-data.co.uk hasn't published yet (needs FOOTBALL_DATA_ORG_KEY).
        recent = results[results["kickoff"] > results["kickoff"].max() - pd.Timedelta(days=200)]
        known = {lg: sorted(set(g["home"]) | set(g["away"])) for lg, g in recent.groupby("league")}
        fixtures = fdorg.merge(fixtures, fdorg.load_fixtures(
            {lg: t for lg, t in known.items() if lg in leagues}))
        preds = []
        now = pd.Timestamp.now(tz="UTC") - pd.Timedelta(hours=2) - pd.Timedelta(days=include_past_days)
        for _, f in fixtures[fixtures["kickoff"] >= now].iterrows():
            p = predict_row(f, models.get(f["league"]), results)
            if p:
                preds.append(p)
        uefa_results = pd.DataFrame()
        if "CL" in leagues:
            try:
                rows, uefa_results = uefa.load(results)
                preds += [predict_uefa(r) for r in rows]
            except Exception:  # never let the UEFA part break the domestic picks
                log.exception("UEFA picks failed")
        with self._lock:
            self.results, self.models, self.predictions = results, models, preds
            self.uefa_results = uefa_results
            self.updated_at = datetime.now(timezone.utc)
        log.info("Ready: %d models, %d upcoming predictions", len(models), len(preds))

    # -------------------------------------------------- queries
    def upcoming(self, leagues: list[str] | None = None, days: int | None = None,
                 date: str | None = None) -> list[Prediction]:
        preds = self.predictions
        if leagues:
            preds = [p for p in preds if p.league in leagues]
        if date:
            preds = [p for p in preds if p.local_kickoff.strftime("%Y-%m-%d") == date]
        elif days is not None:
            limit = datetime.now(LOCAL) + timedelta(days=days)
            preds = [p for p in preds if p.local_kickoff <= limit]
        return sorted(preds, key=lambda p: p.kickoff)

    def today(self, leagues: list[str] | None = None) -> list[Prediction]:
        """Today's matches; if none are left today, the next day that has games."""
        preds = self.upcoming(leagues)
        if not preds:
            return []
        today = datetime.now(LOCAL).strftime("%Y-%m-%d")
        todays = [p for p in preds if p.local_kickoff.strftime("%Y-%m-%d") == today]
        if todays:
            return todays
        first_day = preds[0].local_kickoff.strftime("%Y-%m-%d")
        return [p for p in preds if p.local_kickoff.strftime("%Y-%m-%d") == first_day]

    def find_match(self, query: str) -> Prediction | None:
        words = [w for w in query.lower().replace(" vs ", " ").replace(" v ", " ").split() if w]
        best, best_score = None, 0
        for p in self.predictions:
            name = f"{p.home} {p.away}".lower()
            score = sum(1 for w in words if w in name)
            if score > best_score:
                best, best_score = p, score
        return best

    def team_form(self, query: str) -> dict | None:
        q = query.lower().strip()
        teams = sorted(set(self.results["home"]) | set(self.results["away"]))
        match = next((t for t in teams if t.lower() == q), None) or next(
            (t for t in teams if q in t.lower()), None)
        if not match:
            return None
        games = self.results[(self.results["home"] == match) | (self.results["away"] == match)].tail(5)
        rows = []
        for _, g in games.iloc[::-1].iterrows():
            rows.append({"date": g["kickoff"].astimezone(LOCAL).strftime("%d %b"),
                         "home": g["home"], "away": g["away"],
                         "score": f"{int(g['hg'])}-{int(g['ag'])}"})
        league = games["league"].iloc[-1] if len(games) else None
        lm = self.models.get(league) if league else None
        rating = None
        if lm and lm.index(match) is not None:
            i = lm.index(match)
            rank = sorted(lm.teams, key=lambda t: -(lm.attack[lm.index(t)] - lm.defence[lm.index(t)]))
            rating = {"rank": rank.index(match) + 1, "of": len(lm.teams)}
        return {"team": match, "league": league, "form": _form(self.results, match),
                "games": rows, "rating": rating}


def predict_row(f, lm: model.LeagueModel | None, results: pd.DataFrame) -> Prediction | None:
    if lm is None:
        return None
    eg = lm.expected_goals(f["home"], f["away"])
    if eg is None:
        return None
    sm = model.score_matrix(*eg, lm.rho)
    raw = markets.market_probs(sm)
    probs = calibrate.apply({k: raw[k] for k in GOAL_MARKETS})
    oneX2 = blend(raw, markets.implied_probs(f), MODEL_WEIGHT_1X2)
    probs.update(oneX2)
    probs["1X"] = oneX2["1"] + oneX2["X"]
    probs["X2"] = oneX2["X"] + oneX2["2"]
    probs["12"] = oneX2["1"] + oneX2["2"]
    # Nothing in football is a sure thing: red cards, keepers' days, freak 0-0s.
    # The backtest's most confident band (95%+) actually landed ~96%, so cap there.
    probs = {k: min(max(v, 1 - PROB_CAP), PROB_CAP) for k, v in probs.items()}
    pid = f"{f['league']}-{f['kickoff'].strftime('%Y%m%d')}-{f['home']}-{f['away']}".replace(" ", "_")
    pred = Prediction(
        id=pid, league=f["league"], kickoff=f["kickoff"].to_pydatetime(), home=f["home"],
        away=f["away"], xg_home=eg[0], xg_away=eg[1], probs=probs, odds=markets.market_odds(f),
        top_scores=markets.top_scores(sm), quality=lm.data_quality(f["home"], f["away"]),
        form_home=_form(results, f["home"]), form_away=_form(results, f["away"]),
    )
    pred.best_pick = best_pick(pred)
    pred.value = value_bets(pred)
    return pred


def predict_uefa(r: dict) -> Prediction:
    """A Champions League game rated by the cross-league model (no odds in the free feed)."""
    lam, mu = r["xg"]
    sm = model.score_matrix(lam, mu, uefa.RHO)
    raw = markets.market_probs(sm)
    probs = calibrate.apply({k: raw[k] for k in GOAL_MARKETS})
    probs.update({k: raw[k] for k in ("1", "X", "2", "1X", "X2", "12")})
    probs = {k: min(max(v, 1 - PROB_CAP), PROB_CAP) for k, v in probs.items()}
    ko = r["kickoff"]
    pid = f"CL-{ko.strftime('%Y%m%d')}-{r['home']}-{r['away']}".replace(" ", "_")
    pred = Prediction(id=pid, league="CL", kickoff=ko.to_pydatetime(), home=r["home"], away=r["away"],
                      xg_home=lam, xg_away=mu, probs=probs, odds={}, top_scores=markets.top_scores(sm),
                      quality=r["quality"], stage=r.get("stage", ""),
                      home_country=r.get("home_country", ""), away_country=r.get("away_country", ""))
    pred.best_pick = best_pick(pred)
    pred.value = []
    return pred


# ------------------------------------------------------------------ pick lists
BEST_PICK_MARKETS = ["1", "2", "1X", "X2", "O1.5", "O2.5", "U2.5", "U3.5", "BTTS", "NG"]
def best_pick(p: Prediction, min_odds: float = config.MIN_PICK_ODDS) -> dict | None:
    """Most likely outcome that still pays at least `min_odds`."""
    cands = []
    for mk in BEST_PICK_MARKETS:
        prob = p.probs.get(mk, 0)
        odds, _ = p.price(mk)
        if odds >= min_odds:
            cands.append((prob, mk))
    if not cands:
        return None
    prob, mk = max(cands)
    leg = p.leg(mk)
    leg["confidence"] = confidence(prob, p.quality)
    return leg


def value_bets(p: Prediction) -> list[dict]:
    out = []
    for mk in config.VALUE_MARKETS:
        if mk not in p.odds:
            continue
        prob, odds = p.probs[mk], p.odds[mk]
        edge = prob * odds - 1
        if edge >= config.VALUE_MIN_EDGE and prob >= config.VALUE_MIN_PROB:
            leg = p.leg(mk)
            leg["edge"] = round(edge, 3)
            out.append(leg)
    return sorted(out, key=lambda x: -x["edge"])


def _acca(legs: list[dict], name: str, note: str = "") -> dict:
    prob = math.prod(l["prob"] for l in legs) if legs else 0.0
    odds = math.prod(l["odds"] for l in legs) if legs else 0.0
    return {"name": name, "legs": legs, "size": len(legs),
            "combined_prob": round(prob, 4), "combined_odds": round(odds, 2),
            "all_odds_real": all(l["odds_real"] for l in legs),
            "value": bool(legs) and prob * odds > 1.0, "note": note}


def super_acca(preds: list[Prediction], max_legs: int = 10, min_legs: int = 8) -> dict:
    """Best pick from each league, strongest 8-10 legs."""
    by_league: dict[str, dict] = {}
    for p in preds:
        if p.quality < 0.4 or not p.best_pick:
            continue
        bp = p.best_pick
        if bp["prob"] < config.SUPER_ACCA_MIN_PROB:
            continue
        if p.league not in by_league or bp["prob"] > by_league[p.league]["prob"]:
            by_league[p.league] = bp
    legs = sorted(by_league.values(), key=lambda l: -l["prob"])[:max_legs]
    note = ""
    if len(legs) < min_legs:
        note = (f"Only {len(legs)} league(s) had a pick at {config.SUPER_ACCA_MIN_PROB:.0%}+ "
                f"in this window; select more leagues or wait for more fixtures.")
    acca = _acca(legs, "Super Acca", note)
    acca["split"] = split_acca(legs)
    return acca


def split_acca(legs: list[dict]) -> list[dict]:
    if len(legs) < 6:
        return []
    half = math.ceil(len(legs) / 2)
    return [_acca(legs[0::2], "Split A"), _acca(legs[1::2], "Split B")] if half else []


SAFE_MARKETS = ["1X", "X2", "O1.5", "H0.5", "A0.5", "U3.5", "1", "2"]


def safest_acca(preds: list[Prediction], legs: int = 5, min_odds: float = 1.10) -> dict:
    """The highest-probability leg per match that still pays 1.10+, most likely first."""
    cands = []
    for p in preds:
        if p.quality < 0.4:
            continue
        options = [m for m in SAFE_MARKETS if p.price(m)[0] >= min_odds]
        if not options:
            continue
        mk = max(options, key=lambda m: p.probs.get(m, 0))
        prob = p.probs[mk]
        if prob >= config.SAFE_ACCA_MIN_PROB:
            cands.append(p.leg(mk))
    chosen = sorted(cands, key=lambda l: -l["prob"])[:legs]
    note = "" if len(chosen) == legs else f"Only {len(chosen)} leg(s) reached {config.SAFE_ACCA_MIN_PROB:.0%}+."
    return _acca(chosen, "Safest Acca", note)


ROLLOVER_MARKETS = ["O0.5", "O1.5", "1X", "X2", "H0.5", "A0.5", "U3.5", "12", "1", "2"]


def rollover(preds: list[Prediction], options: int = 3) -> dict:
    """Best 2-4 leg slip with combined odds of 1.30-1.50, most likely to win.

    Every match offers its safest legs (each 80%+). All combinations of 2 to 4 legs from
    different matches are tried; those paying 1.30-1.50 are ranked by the chance that
    every leg wins. The top slips use different matches where possible.
    """
    from itertools import combinations

    lo, hi = config.ROLLOVER_ODDS
    min_legs, max_legs = config.ROLLOVER_LEGS
    per_match = []
    for p in preds:
        if p.quality < 0.4:
            continue
        legs = [p.leg(m) for m in ROLLOVER_MARKETS
                if p.probs.get(m, 0) >= config.ROLLOVER_MIN_PROB and p.price(m)[0] > 1.0]
        legs.sort(key=lambda l: -l["prob"])
        if legs:
            per_match.append(legs[:3])
    # Keep the search small: the 14 matches with the safest top leg.
    per_match.sort(key=lambda legs: -legs[0]["prob"])
    per_match = per_match[:14]
    slips = []
    for k in range(min_legs, max_legs + 1):
        for match_set in combinations(range(len(per_match)), k):
            stack = [[]]
            for mi in match_set:
                stack = [s + [leg] for s in stack for leg in per_match[mi]]
            for legs in stack:
                odds = math.prod(l["odds"] for l in legs)
                if lo <= odds <= hi:
                    slips.append((math.prod(l["prob"] for l in legs), odds, legs))
    slips.sort(key=lambda s: (-s[0], len(s[2])))
    chosen, used = [], set()
    for prob, odds, legs in slips:
        ids = {l["match_id"] for l in legs}
        if chosen and ids & used:
            continue
        chosen.append(_acca(legs, f"Rollover option {len(chosen) + 1}"))
        used |= ids
        if len(chosen) == options:
            break
    survival = {}
    if chosen:
        top = chosen[0]["combined_prob"]
        survival = {d: round(top ** d, 3) for d in (3, 5, 7, 10, 14)}
    return {"name": "Rollover", "slips": chosen, "survival": survival,
            "odds_range": [lo, hi], "legs_range": [min_legs, max_legs]}
