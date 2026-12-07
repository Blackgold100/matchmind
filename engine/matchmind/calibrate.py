"""Correct the model's probabilities using its own backtest.

For each market we fit   logit(actual) = a + b * logit(predicted)   on walk-forward
predictions. If the model says 92% for "Under 3.5" but such picks only landed 85%
of the time, this pulls future 92% calls down to about 85%. The fitted (a, b) pairs
are saved to data/calibration.json and applied to every live prediction.
"""
from __future__ import annotations

import json

import numpy as np
import pandas as pd
from scipy.optimize import minimize

from . import config
from .backtest import outcome
from .markets import MARKETS

CALIB_PATH = config.DATA_DIR / "calibration.json"
_cache: dict | None = None


def _logit(p):
    p = np.clip(p, 1e-4, 1 - 1e-4)
    return np.log(p / (1 - p))


def fit(bt: pd.DataFrame) -> dict:
    params = {}
    for mk in MARKETS:
        col = f"p_{mk}"
        if col not in bt.columns:
            continue
        x = _logit(bt[col].to_numpy(float))
        y = np.array([outcome(mk, h, a) for h, a in zip(bt["hg"], bt["ag"])], dtype=float)

        def nll(ab):
            z = ab[0] + ab[1] * x
            return np.sum(np.logaddexp(0, z) - y * z) + 0.5 * ((ab[1] - 1) ** 2 + ab[0] ** 2)

        res = minimize(nll, [0.0, 1.0], method="L-BFGS-B", bounds=[(-2, 2), (0.3, 2.0)])
        params[mk] = [round(float(res.x[0]), 4), round(float(res.x[1]), 4)]
    CALIB_PATH.parent.mkdir(parents=True, exist_ok=True)
    CALIB_PATH.write_text(json.dumps(params, indent=1))
    global _cache
    _cache = params
    return params


def load() -> dict:
    global _cache
    if _cache is None:
        _cache = json.loads(CALIB_PATH.read_text()) if CALIB_PATH.exists() else {}
    return _cache


def apply(probs: dict[str, float]) -> dict[str, float]:
    params = load()
    out = dict(probs)
    for mk, p in probs.items():
        if mk in params:
            a, b = params[mk]
            out[mk] = float(1 / (1 + np.exp(-(a + b * _logit(p)))))
    # Keep complementary markets consistent after independent corrections.
    for over, under in (("O0.5", "U0.5"), ("O1.5", "U1.5"), ("O2.5", "U2.5"), ("O3.5", "U3.5"),
                        ("BTTS", "NG")):
        if over not in out:
            continue
        has_o, has_u = over in params, under in params and under in out
        if has_o and has_u:
            o = (out[over] + 1 - out[under]) / 2
        elif has_o:
            o = out[over]
        elif has_u:
            o = 1 - out[under]
        else:
            continue
        out[over], out[under] = o, 1 - o
    return out
