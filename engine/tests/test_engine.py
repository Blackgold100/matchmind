"""Run from the engine/ folder:  python -m unittest discover tests"""
import unittest
from datetime import datetime, timedelta, timezone

import pandas as pd

from matchmind import backtest, calibrate, insights, markets, model, picks


class Markets(unittest.TestCase):
    def test_combined_markets_settle(self):
        won = {(mk, s) for mk in markets.COMBO_MARKETS for s in ((2, 1), (1, 0), (0, 0), (1, 1), (2, 2), (0, 3))
               if backtest.outcome(mk, *s)}
        self.assertIn(("1+O2.5", (2, 1)), won)
        self.assertNotIn(("1+O2.5", (1, 0)), won)
        self.assertIn(("1/O2.5", (1, 0)), won)
        self.assertIn(("12/O2.5", (2, 2)), won)
        self.assertNotIn(("12/O2.5", (0, 0)), won)
        self.assertNotIn(("12/O2.5", (1, 1)), won)
        self.assertNotIn(("12+O2.5", (2, 2)), won)
        self.assertIn(("2+O1.5", (0, 3)), won)

    def test_grid_matches_settlement(self):
        m = model.score_matrix(1.6, 1.1, -0.05)
        p = markets.market_probs(m)
        for mk in markets.MARKETS:
            total = sum(m[i, j] for i in range(11) for j in range(11) if backtest.outcome(mk, i, j))
            self.assertAlmostEqual(p[mk], total, places=9, msg=mk)

    def test_final_probs_are_consistent(self):
        for lam, mu in ((0.4, 2.9), (1.4, 1.2), (3.1, 0.5)):
            p = picks.final_probs(markets.market_probs(model.score_matrix(lam, mu, -0.05)))
            self.assertLessEqual(p["1+O2.5"], min(p["1"], p["O2.5"]) + 1e-9)
            self.assertGreaterEqual(p["12/O2.5"], max(p["12"], p["O2.5"]) - 1e-9)
            self.assertTrue(all(0.04 <= v <= 0.96 for v in p.values()))


class OddsFree(unittest.TestCase):
    def test_prices_never_change_chances_or_picks(self):
        teams = [f"T{i}" for i in range(8)]
        rows, day = [], pd.Timestamp("2026-08-01", tz="UTC")
        for n, (h, a) in enumerate((h, a) for _ in range(2) for h in teams for a in teams if h != a):
            strong = 8 - teams.index(h)
            rows.append({"league": "E0", "season": "2627", "kickoff": day + pd.Timedelta(days=n), "home": h, "away": a,
                         "hg": strong // 3 + n % 2, "ag": n % 3, "hxg": float("nan"), "axg": float("nan"),
                         "hst": strong, "ast": 3.0})
        res = pd.DataFrame(rows)
        lm = model.fit_league(res, "E0")
        game = {"league": "E0", "kickoff": res["kickoff"].max() + pd.Timedelta(days=2), "home": "T0", "away": "T7"}
        bare = picks.predict_row(game, lm, res)
        priced = picks.predict_row({**game, "odds_h": 9.0, "odds_d": 1.5, "odds_a": 1.4, "odds_o25": 5.0, "odds_u25": 1.1}, lm, res)
        self.assertEqual(bare.probs, priced.probs)
        self.assertEqual(bare.best_pick["market"], priced.best_pick["market"])
        self.assertTrue(any(i["kind"] == "record" for i in bare.insights))
        self.assertTrue(any(i["kind"] == "shots" for i in bare.insights))


    def test_long_shot_uses_separate_days(self):
        start = datetime(2027, 1, 2, 15, tzinfo=timezone.utc)
        preds = [picks.Prediction(id=f"{d}-{g}", league="E0", kickoff=start + timedelta(days=d), home=f"H{d}{g}", away=f"A{d}{g}" if g else "Same",
                                  xg_home=1, xg_away=1, probs={"1": 0.55 + g / 100, "X": 0.25, "2": 0.20 - g / 100}, odds={}, top_scores=[], quality=1.0)
                 for d in range(3) for g in range(3)]
        slip = picks.long_shot(preds, "5")
        self.assertEqual(len({l["local_day"] for l in slip["legs"]}), 3)
        self.assertGreaterEqual(slip["combined_odds"], 5)
        teams = [t for l in slip["legs"] for t in (l["home"], l["away"])]
        self.assertEqual(len(teams), len(set(teams)))
        self.assertEqual(picks.long_shot(preds[:3], "5")["legs"], [])


if __name__ == "__main__":
    unittest.main()
