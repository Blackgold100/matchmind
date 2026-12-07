"""Turn a score-probability grid into betting-market probabilities."""
from __future__ import annotations

import numpy as np

# Market key -> (short label, long label)
MARKETS: dict[str, tuple[str, str]] = {
    "1": ("1", "Home win"),
    "X": ("X", "Draw"),
    "2": ("2", "Away win"),
    "1X": ("1X", "Home or draw"),
    "X2": ("X2", "Away or draw"),
    "12": ("12", "Either team wins"),
    "O0.5": ("Over 0.5", "At least 1 goal"),
    "O1.5": ("Over 1.5", "Over 1.5 goals"),
    "U1.5": ("Under 1.5", "Under 1.5 goals"),
    "O2.5": ("Over 2.5", "Over 2.5 goals"),
    "U2.5": ("Under 2.5", "Under 2.5 goals"),
    "O3.5": ("Over 3.5", "Over 3.5 goals"),
    "U3.5": ("Under 3.5", "Under 3.5 goals"),
    "BTTS": ("GG", "Both teams score"),
    "NG": ("NG", "Not both teams score"),
    "H0.5": ("Home Over 0.5", "Home team scores"),
    "A0.5": ("Away Over 0.5", "Away team scores"),
}

# Markets considered when choosing a match's single best pick or acca legs.
PICK_MARKETS = ["1", "2", "1X", "X2", "12", "O1.5", "O2.5", "U2.5", "U3.5", "BTTS", "NG",
                "H0.5", "A0.5"]


def market_probs(m: np.ndarray) -> dict[str, float]:
    n = m.shape[0]
    i, j = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
    total = i + j
    p = {
        "1": m[i > j].sum(),
        "X": m[i == j].sum(),
        "2": m[i < j].sum(),
    }
    p["1X"] = p["1"] + p["X"]
    p["X2"] = p["X"] + p["2"]
    p["12"] = p["1"] + p["2"]
    for line in (0.5, 1.5, 2.5, 3.5):
        over = m[total > line].sum()
        p[f"O{line}"] = over
        p[f"U{line}"] = 1 - over
    p["BTTS"] = m[(i > 0) & (j > 0)].sum()
    p["NG"] = 1 - p["BTTS"]
    p["H0.5"] = m[i > 0].sum()
    p["A0.5"] = m[j > 0].sum()
    return {k: float(v) for k, v in p.items()}


def top_scores(m: np.ndarray, k: int = 3) -> list[tuple[str, float]]:
    flat = np.argsort(m, axis=None)[::-1][:k]
    out = []
    for f in flat:
        i, j = np.unravel_index(f, m.shape)
        out.append((f"{i}-{j}", float(m[i, j])))
    return out


def market_odds(row) -> dict[str, float]:
    """Bookmaker prices for the markets the feed carries; others are estimated.

    Real prices: 1, X, 2 (and Over/Under 2.5 for main leagues).
    Double chance prices are derived from the 1X2 prices with the bookmaker margin
    kept, so they are close to, but not exactly, what a sportsbook shows.
    """
    odds: dict[str, float] = {}
    h, d, a = row.get("odds_h"), row.get("odds_d"), row.get("odds_a")
    if all(isinstance(x, float) and x > 1 for x in (h, d, a)):
        odds["1"], odds["X"], odds["2"] = h, d, a
        odds["1X"] = 1 / (1 / h + 1 / d)
        odds["X2"] = 1 / (1 / d + 1 / a)
        odds["12"] = 1 / (1 / h + 1 / a)
    o, u = row.get("odds_o25"), row.get("odds_u25")
    if isinstance(o, float) and o > 1:
        odds["O2.5"] = o
    if isinstance(u, float) and u > 1:
        odds["U2.5"] = u
    return odds


def implied_probs(row) -> dict[str, float] | None:
    """Market 1X2 probabilities with the bookmaker margin removed."""
    h, d, a = row.get("odds_h"), row.get("odds_d"), row.get("odds_a")
    if not all(isinstance(x, float) and x > 1 for x in (h, d, a)):
        return None
    inv = np.array([1 / h, 1 / d, 1 / a])
    inv = inv / inv.sum()
    return {"1": float(inv[0]), "X": float(inv[1]), "2": float(inv[2])}
