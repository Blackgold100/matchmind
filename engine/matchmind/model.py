"""Dixon-Coles goal model, fitted per league.

Each team gets an attack and a defence rating, plus one home advantage per league.
Expected goals for a match:

    home goals ~ Poisson(exp(base + home_adv + attack[home] + defence[away]))
    away goals ~ Poisson(exp(base + attack[away] + defence[home]))

with the Dixon-Coles adjustment (rho) for the low scores 0-0, 1-0, 0-1 and 1-1, which
plain Poisson gets wrong. Recent matches count more (exponential time decay), and a
small ridge penalty pulls teams with little data toward the league average.

The attack/defence fit uses a blend of real goals, shots on target (turned into goals at
the league's usual conversion rate) and expected goals (xG) wherever the feed has them.
They are steadier signals of team strength than the goals actually scored. No bookmaker
prices are used anywhere in the model.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from scipy.special import gammaln

MAX_GOALS = 10
DECAY_PER_DAY = 0.0025      # a match a year ago counts ~40% as much as today's
RIDGE = 0.05                # pull toward league average for thin data
XG_WEIGHT = 0.25            # share of xG in the blended goal signal (where xG exists)
SOT_WEIGHT = 0.5            # share of shots on target (where they exist); best in the walk-forward test
MIN_MATCHES = 60            # a league needs this many results to be modelled


@dataclass
class LeagueModel:
    league: str
    teams: list[str]
    attack: np.ndarray
    defence: np.ndarray
    base: float
    home_adv: float
    rho: float
    fitted_at: pd.Timestamp
    n_matches: int
    team_matches: dict[str, float] = field(default_factory=dict)  # weighted recent matches

    def index(self, team: str) -> int | None:
        try:
            return self.teams.index(team)
        except ValueError:
            return None

    def expected_goals(self, home: str, away: str) -> tuple[float, float] | None:
        h, a = self.index(home), self.index(away)
        if h is None or a is None:
            return None
        lam = np.exp(self.base + self.home_adv + self.attack[h] + self.defence[a])
        mu = np.exp(self.base + self.attack[a] + self.defence[h])
        return float(lam), float(mu)

    def score_matrix(self, home: str, away: str) -> np.ndarray | None:
        eg = self.expected_goals(home, away)
        if eg is None:
            return None
        return score_matrix(*eg, self.rho)

    def data_quality(self, home: str, away: str) -> float:
        """0..1: how much recent evidence we hold on both teams."""
        n = min(self.team_matches.get(home, 0.0), self.team_matches.get(away, 0.0))
        return float(min(1.0, n / 20.0))


def _poisson_pmf(k: np.ndarray, lam: float) -> np.ndarray:
    return np.exp(k * np.log(lam) - lam - gammaln(k + 1))


def score_matrix(lam: float, mu: float, rho: float) -> np.ndarray:
    """P(home scores i, away scores j) for i, j in 0..MAX_GOALS."""
    k = np.arange(MAX_GOALS + 1)
    m = np.outer(_poisson_pmf(k, lam), _poisson_pmf(k, mu))
    m[0, 0] *= 1 - lam * mu * rho
    m[0, 1] *= 1 + lam * rho
    m[1, 0] *= 1 + mu * rho
    m[1, 1] *= 1 - rho
    m = np.clip(m, 0, None)
    return m / m.sum()


def _tau(x, y, lam, mu, rho):
    t = np.ones_like(lam)
    t = np.where((x == 0) & (y == 0), 1 - lam * mu * rho, t)
    t = np.where((x == 0) & (y == 1), 1 + lam * rho, t)
    t = np.where((x == 1) & (y == 0), 1 + mu * rho, t)
    t = np.where((x == 1) & (y == 1), 1 - rho, t)
    return np.clip(t, 1e-10, None)


def fit_league(results: pd.DataFrame, league: str, as_of: pd.Timestamp | None = None) -> LeagueModel | None:
    """Fit one league on matches played before `as_of` (default: all)."""
    df = results[results["league"] == league]
    if as_of is not None:
        df = df[df["kickoff"] < as_of]
    if len(df) < MIN_MATCHES:
        return None
    as_of = as_of or df["kickoff"].max() + pd.Timedelta(days=1)

    teams = sorted(set(df["home"]) | set(df["away"]))
    idx = {t: i for i, t in enumerate(teams)}
    n = len(teams)
    hi = df["home"].map(idx).to_numpy()
    ai = df["away"].map(idx).to_numpy()
    hg = df["hg"].to_numpy(float)
    ag = df["ag"].to_numpy(float)
    days = (as_of - df["kickoff"]).dt.total_seconds().to_numpy() / 86400.0
    w = np.exp(-DECAY_PER_DAY * days)

    # Blended goal signal for strength (xG where present); integer goals for rho.
    hxg = df["hxg"].to_numpy(float)
    axg = df["axg"].to_numpy(float)
    has_xg = ~np.isnan(hxg) & ~np.isnan(axg)
    hst = df["hst"].to_numpy(float) if "hst" in df else np.full(len(df), np.nan)
    ast = df["ast"].to_numpy(float) if "ast" in df else np.full(len(df), np.nan)
    has_sot = ~np.isnan(hst) & ~np.isnan(ast)
    shots = (w * (hst + ast))[has_sot].sum()
    per_shot = (w * (hg + ag))[has_sot].sum() / shots if shots > 0 else 0.0
    wx = np.where(has_xg, XG_WEIGHT, 0.0)
    ws = np.where(has_sot, SOT_WEIGHT, 0.0)

    def signal(goals, xg, sot):
        return (1 - wx - ws) * goals + wx * np.nan_to_num(xg) + ws * per_shot * np.nan_to_num(sot)

    hs, as_ = signal(hg, hxg, hst), signal(ag, axg, ast)
    s00, s01 = (hg == 0) & (ag == 0), (hg == 0) & (ag == 1)
    s10, s11 = (hg == 1) & (ag == 0), (hg == 1) & (ag == 1)
    pull = RIDGE * w.sum() / len(w)

    def unpack(p):
        att = p[:n] - p[:n].mean()
        dfn = p[n:2 * n] - p[n:2 * n].mean()
        return att, dfn, p[2 * n], p[2 * n + 1], p[2 * n + 2]

    def nll(p):
        att, dfn, base, home, rho = unpack(p)
        lam = np.exp(base + home + att[hi] + dfn[ai])
        mu = np.exp(base + att[ai] + dfn[hi])
        # Poisson log-likelihood on the blended signal (gamma form allows non-integers).
        t = _tau(hg, ag, lam, mu, rho)
        ll = hs * np.log(lam) - lam - gammaln(hs + 1) + as_ * np.log(mu) - mu - gammaln(as_ + 1) + np.log(t)
        # Exact slopes, so the fit takes milliseconds instead of seconds.
        g_lam = w * (hs - lam + (s01 * lam * rho - s00 * lam * mu * rho) / t)
        g_mu = w * (as_ - mu + (s10 * mu * rho - s00 * lam * mu * rho) / t)
        g_rho = w * (s01 * lam + s10 * mu - s00 * lam * mu - s11) / t
        g_att = np.bincount(hi, g_lam, n) + np.bincount(ai, g_mu, n) - 2 * pull * att
        g_dfn = np.bincount(ai, g_lam, n) + np.bincount(hi, g_mu, n) - 2 * pull * dfn
        grad = np.concatenate([g_att - g_att.mean(), g_dfn - g_dfn.mean(),
                               [(g_lam + g_mu).sum(), g_lam.sum(), g_rho.sum()]])
        return -(w * ll).sum() + pull * (np.sum(att ** 2) + np.sum(dfn ** 2)), -grad

    base0 = float(np.log(max((hg.sum() + ag.sum()) / (2 * len(hg)), 0.3)))
    x0 = np.concatenate([np.zeros(2 * n), [base0, 0.25, -0.05]])
    bounds = [(-3, 3)] * (2 * n) + [(-2, 2), (-1, 1), (-0.3, 0.3)]
    res = minimize(nll, x0, jac=True, method="L-BFGS-B", bounds=bounds, options={"maxiter": 500})
    att, dfn, base, home, rho = unpack(res.x)

    recent = {}
    for t, i in idx.items():
        recent[t] = float(w[(hi == i) | (ai == i)].sum())

    return LeagueModel(league, teams, att, dfn, float(base), float(home), float(rho),
                       as_of, len(df), recent)


def fit_all(results: pd.DataFrame, leagues: list[str], as_of: pd.Timestamp | None = None) -> dict[str, LeagueModel]:
    models = {}
    for code in leagues:
        m = fit_league(results, code, as_of)
        if m is not None:
            models[code] = m
    return models
