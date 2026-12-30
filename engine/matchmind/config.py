"""Settings and the league registry.

All data comes from football-data.co.uk, which is free, needs no API key and
publishes current-season results (with xG for the main leagues) plus upcoming
fixtures with bookmaker odds, refreshed twice a week.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent  # the engine/ folder
DATA_DIR = Path(os.getenv("MATCHMIND_DATA_DIR", BASE_DIR / "data"))
CACHE_DIR = DATA_DIR / "cache"

SOURCE_URL = "https://www.football-data.co.uk"

TIMEZONE = os.getenv("MATCHMIND_TZ", "Africa/Lagos")
DATA_TIMEZONE = "Europe/London"  # football-data.co.uk times are UK time

# Website data folder the export writes to (repo root /data).
EXPORT_DIR = Path(os.getenv("MATCHMIND_EXPORT_DIR", BASE_DIR.parent / "data"))

# Seasons of history used to rate teams (current season + this many before).
HISTORY_SEASONS = int(os.getenv("MATCHMIND_HISTORY_SEASONS", "3"))


@dataclass(frozen=True)
class League:
    code: str          # football-data.co.uk code, e.g. "E0" or "DNK"
    name: str
    country: str
    kind: str          # "main" (per-season files) or "extra" (one file, all seasons)
    flag: str = ""

    @property
    def label(self) -> str:
        return f"{self.flag} {self.name}".strip()


LEAGUES: dict[str, League] = {
    lg.code: lg
    for lg in [
        # Main leagues: one CSV per season, includes xG and over/under odds.
        League("E0", "Premier League", "England", "main", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"),
        League("E1", "Championship", "England", "main", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"),
        League("E2", "League One", "England", "main", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"),
        League("E3", "League Two", "England", "main", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"),
        League("EC", "National League", "England", "main", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"),
        League("SC0", "Premiership", "Scotland", "main", "🏴󠁧󠁢󠁳󠁣󠁴󠁿"),
        League("SC1", "Championship", "Scotland", "main", "🏴󠁧󠁢󠁳󠁣󠁴󠁿"),
        League("SC2", "League One", "Scotland", "main", "🏴󠁧󠁢󠁳󠁣󠁴󠁿"),
        League("SC3", "League Two", "Scotland", "main", "🏴󠁧󠁢󠁳󠁣󠁴󠁿"),
        League("D1", "Bundesliga", "Germany", "main", "🇩🇪"),
        League("D2", "2. Bundesliga", "Germany", "main", "🇩🇪"),
        League("I1", "Serie A", "Italy", "main", "🇮🇹"),
        League("I2", "Serie B", "Italy", "main", "🇮🇹"),
        League("SP1", "La Liga", "Spain", "main", "🇪🇸"),
        League("SP2", "Segunda División", "Spain", "main", "🇪🇸"),
        League("F1", "Ligue 1", "France", "main", "🇫🇷"),
        League("F2", "Ligue 2", "France", "main", "🇫🇷"),
        League("N1", "Eredivisie", "Netherlands", "main", "🇳🇱"),
        League("B1", "Pro League", "Belgium", "main", "🇧🇪"),
        League("P1", "Liga Portugal", "Portugal", "main", "🇵🇹"),
        League("T1", "Süper Lig", "Turkey", "main", "🇹🇷"),
        League("G1", "Super League", "Greece", "main", "🇬🇷"),
        # Extra leagues: one CSV with every season, 1X2 odds only.
        League("ARG", "Liga Profesional", "Argentina", "extra", "🇦🇷"),
        League("AUT", "Bundesliga", "Austria", "extra", "🇦🇹"),
        League("BRA", "Série A", "Brazil", "extra", "🇧🇷"),
        League("CHN", "Super League", "China", "extra", "🇨🇳"),
        League("DNK", "Superliga", "Denmark", "extra", "🇩🇰"),
        League("FIN", "Veikkausliiga", "Finland", "extra", "🇫🇮"),
        League("IRL", "Premier Division", "Ireland", "extra", "🇮🇪"),
        League("JPN", "J1 League", "Japan", "extra", "🇯🇵"),
        League("MEX", "Liga MX", "Mexico", "extra", "🇲🇽"),
        League("NOR", "Eliteserien", "Norway", "extra", "🇳🇴"),
        League("POL", "Ekstraklasa", "Poland", "extra", "🇵🇱"),
        League("ROU", "SuperLiga", "Romania", "extra", "🇷🇴"),
        League("RUS", "Premier League", "Russia", "extra", "🇷🇺"),
        League("SWE", "Allsvenskan", "Sweden", "extra", "🇸🇪"),
        League("SWZ", "Super League", "Switzerland", "extra", "🇨🇭"),
        League("USA", "MLS", "USA", "extra", "🇺🇸"),
        # UEFA: predicted across leagues by uefa.py (needs FOOTBALL_DATA_ORG_KEY).
        League("CL", "Champions League", "Europe", "uefa", "🇪🇺"),
    ]
}

# Flag for each country a team can come from (league countries + Champions League entrants).
FLAGS = {
    "England": "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "Scotland": "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "Wales": "🏴󠁧󠁢󠁷󠁬󠁳󠁿",
    "Germany": "🇩🇪", "Italy": "🇮🇹", "Spain": "🇪🇸", "France": "🇫🇷", "Netherlands": "🇳🇱",
    "Belgium": "🇧🇪", "Portugal": "🇵🇹", "Turkey": "🇹🇷", "Greece": "🇬🇷", "Argentina": "🇦🇷",
    "Austria": "🇦🇹", "Brazil": "🇧🇷", "China": "🇨🇳", "Denmark": "🇩🇰", "Finland": "🇫🇮",
    "Ireland": "🇮🇪", "Japan": "🇯🇵", "Mexico": "🇲🇽", "Norway": "🇳🇴", "Poland": "🇵🇱",
    "Romania": "🇷🇴", "Russia": "🇷🇺", "Sweden": "🇸🇪", "Switzerland": "🇨🇭", "USA": "🇺🇸",
    "Czech Republic": "🇨🇿", "Azerbaijan": "🇦🇿", "Croatia": "🇭🇷", "Ukraine": "🇺🇦",
    "Serbia": "🇷🇸", "Slovakia": "🇸🇰", "Kazakhstan": "🇰🇿", "Cyprus": "🇨🇾", "Monaco": "🇲🇨",
    "Hungary": "🇭🇺", "Bulgaria": "🇧🇬", "Israel": "🇮🇱", "Slovenia": "🇸🇮", "Moldova": "🇲🇩",
    "Europe": "🇪🇺",
}

# Country name used in new_league_fixtures.csv -> league code.
EXTRA_BY_COUNTRY = {lg.country: lg.code for lg in LEAGUES.values() if lg.kind == "extra"}

# The 13 leagues the group asked for, minus the three the free feed lacks
# (Croatia HNL, Serbia SuperLiga, Eerste Divisie). These are every new user's defaults.
DEFAULT_LEAGUES = ["E0", "D1", "SP1", "I1", "T1", "P1", "SC0", "N1", "DNK", "ROU", "ARG", "CL"]

# Pick thresholds (tuned in backtest; see README).
MIN_PICK_ODDS = 1.20        # a leg must pay at least this (fair price) to be a "pick"
SUPER_ACCA_MIN_PROB = 0.70  # each Super Acca leg must be at least this likely
SAFE_ACCA_MIN_PROB = 0.80   # each Safest Acca leg must be at least this likely
ROLLOVER_MIN_PROB = 0.80    # each leg of a rollover slip must be at least this likely
ROLLOVER_ODDS = (1.30, 1.50)  # a rollover slip's combined odds must land in this range
ROLLOVER_LEGS = (2, 4)        # and use this many legs
WIN_COMBO_MIN_PROB = 0.55     # straight-win legs
WIN_COMBO_ODDS = (2.00, 4.00)
WIN_COMBO_LEGS = (2, 4)
# "2 odds" and "3 odds" slips: as few games as possible, chosen on the model's chances only.
TARGETS = {
    "2": {"name": "2 Odds", "odds": (1.90, 2.30), "legs": (1, 2), "min_prob": 0.50},
    "3": {"name": "3 Odds", "odds": (2.90, 3.60), "legs": (1, 3), "min_prob": 0.45},
}
# Slips that mix games from separate days (up to LONG_SHOT_DAYS ahead). In tests, fewer legs at
# 1.50+ landed more often than many short-priced legs reaching the same total.
LONG_SHOT_DAYS = 7
LONG_SHOTS = {
    "5": {"name": "Long Shot 5", "odds": 5, "min_leg": 1.50, "min_prob": 0.50, "max_legs": 10},
    "10": {"name": "Long Shot 10", "odds": 10, "min_leg": 1.50, "min_prob": 0.50, "max_legs": 10},
}
SCORER_MIN_PROB = 0.35        # anytime-scorer legs
SCORER_COMBO_ODDS = (2.50, 6.00)
SCORER_COMBO_LEGS = (2, 3)
VALUE_MIN_EDGE = 0.08       # model chance x odds - 1 must be at least 8%
VALUE_MIN_PROB = 0.25       # ignore long-shot "value" below this chance
# Markets the value finder uses. Off: over 18,266 past "value" bets every market lost money
# (Over 2.5: -7% over 1,812 bets), and it is the only list that depends on bookmaker prices.
VALUE_MARKETS = []
