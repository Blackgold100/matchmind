"""Download, cache and normalise football-data.co.uk files.

Every match, past or upcoming, comes out of here as one row with the same columns:

    league, season, kickoff (UTC), home, away,
    hg, ag (goals; NaN for fixtures), hxg, axg (xG; main leagues only),
    hst, ast (shots on target; main leagues only),
    odds_h, odds_d, odds_a, odds_o25, odds_u25 (market average; NaN if missing)
"""
from __future__ import annotations

import io
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import httpx
import numpy as np
import pandas as pd

from . import config

log = logging.getLogger(__name__)

COLUMNS = ["league", "season", "kickoff", "home", "away", "hg", "ag", "hxg", "axg", "hst", "ast",
           "odds_h", "odds_d", "odds_a", "odds_o25", "odds_u25"]

FRESH_SECONDS = 6 * 3600  # current files are re-downloaded at most every 6 hours


# ---------------------------------------------------------------- downloading
def _download(path: str, cacheable_forever: bool = False) -> str | None:
    """Return the text of a file on football-data.co.uk, using the local cache."""
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache = config.CACHE_DIR / path.replace("/", "_")
    if cache.exists():
        age = time.time() - cache.stat().st_mtime
        if cacheable_forever or age < FRESH_SECONDS:
            return cache.read_text(encoding="utf-8")
    url = f"{config.SOURCE_URL}/{path}"
    try:
        resp = httpx.get(url, timeout=30, follow_redirects=True)
        resp.raise_for_status()
    except httpx.HTTPError as exc:
        log.warning("Download failed for %s: %s", url, exc)
        return cache.read_text(encoding="utf-8") if cache.exists() else None
    raw = resp.content
    for enc in ("utf-8-sig", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if not text.lstrip().startswith(("Div", "Country", "﻿Div", "﻿Country")):
        log.warning("Unexpected content at %s", url)
        return cache.read_text(encoding="utf-8") if cache.exists() else None
    cache.write_text(text, encoding="utf-8")
    return text


def _read_csv(text: str | None) -> pd.DataFrame:
    if not text:
        return pd.DataFrame()
    df = pd.read_csv(io.StringIO(text.lstrip("﻿")), on_bad_lines="skip", low_memory=False)
    df.columns = [str(c).strip() for c in df.columns]
    return df.loc[:, [c for c in df.columns if c and not c.startswith("Unnamed")]]


# ---------------------------------------------------------------- seasons
def season_code(year: int) -> str:
    """Season starting in `year` -> football-data folder name, e.g. 2026 -> '2627'."""
    return f"{year % 100:02d}{(year + 1) % 100:02d}"


def current_season_start(now: datetime | None = None) -> int:
    now = now or datetime.now(timezone.utc)
    return now.year if now.month >= 7 else now.year - 1


# ---------------------------------------------------------------- normalising
_LONDON = ZoneInfo(config.DATA_TIMEZONE)


def _kickoff(dates: pd.Series, times: pd.Series | None) -> pd.Series:
    t = times.fillna("15:00").astype(str) if times is not None else "15:00"
    stamp = dates.astype(str).str.strip() + " " + t
    parsed = pd.to_datetime(stamp, format="%d/%m/%Y %H:%M", errors="coerce")
    short = pd.to_datetime(stamp, format="%d/%m/%y %H:%M", errors="coerce")
    parsed = parsed.fillna(short)
    local = parsed.dt.tz_localize(_LONDON, nonexistent="shift_forward", ambiguous="NaT")
    return local.dt.tz_convert("UTC")


def _first(df: pd.DataFrame, *names: str) -> pd.Series:
    """First column that exists and has data; later names fill gaps."""
    out = pd.Series(np.nan, index=df.index, dtype=float)
    for n in names:
        if n in df.columns:
            out = out.fillna(pd.to_numeric(df[n], errors="coerce"))
    return out


def _normalise_main(df: pd.DataFrame, league: str, season: str) -> pd.DataFrame:
    if df.empty or "HomeTeam" not in df.columns:
        return pd.DataFrame(columns=COLUMNS)
    out = pd.DataFrame({
        "league": league,
        "season": season,
        "kickoff": _kickoff(df["Date"], df.get("Time")),
        "home": df["HomeTeam"].astype(str).str.strip(),
        "away": df["AwayTeam"].astype(str).str.strip(),
        "hg": _first(df, "FTHG"),
        "ag": _first(df, "FTAG"),
        "hxg": _first(df, "HxG"),
        "axg": _first(df, "AxG"),
        "hst": _first(df, "HST"),
        "ast": _first(df, "AST"),
        # Closing prices are the sharpest; opening/other books fill gaps.
        "odds_h": _first(df, "AvgCH", "AvgH", "BbAvH", "B365CH", "B365H"),
        "odds_d": _first(df, "AvgCD", "AvgD", "BbAvD", "B365CD", "B365D"),
        "odds_a": _first(df, "AvgCA", "AvgA", "BbAvA", "B365CA", "B365A"),
        "odds_o25": _first(df, "AvgC>2.5", "Avg>2.5", "BbAv>2.5", "B365C>2.5", "B365>2.5"),
        "odds_u25": _first(df, "AvgC<2.5", "Avg<2.5", "BbAv<2.5", "B365C<2.5", "B365<2.5"),
    })
    return out.dropna(subset=["kickoff"])


def _normalise_extra(df: pd.DataFrame, league: str) -> pd.DataFrame:
    if df.empty or "Home" not in df.columns:
        return pd.DataFrame(columns=COLUMNS)
    out = pd.DataFrame({
        "league": league,
        "season": df.get("Season", pd.Series("", index=df.index)).astype(str),
        "kickoff": _kickoff(df["Date"], df.get("Time")),
        "home": df["Home"].astype(str).str.strip(),
        "away": df["Away"].astype(str).str.strip(),
        "hg": _first(df, "HG"),
        "ag": _first(df, "AG"),
        "hxg": np.nan,
        "axg": np.nan,
        "hst": np.nan,
        "ast": np.nan,
        "odds_h": _first(df, "AvgCH", "AvgH", "PSCH", "PSH", "B365CH", "B365H"),
        "odds_d": _first(df, "AvgCD", "AvgD", "PSCD", "PSD", "B365CD", "B365D"),
        "odds_a": _first(df, "AvgCA", "AvgA", "PSCA", "PSA", "B365CA", "B365A"),
        "odds_o25": np.nan,
        "odds_u25": np.nan,
    })
    return out.dropna(subset=["kickoff"])


# ---------------------------------------------------------------- public API
def load_results(leagues: list[str] | None = None, now: datetime | None = None) -> pd.DataFrame:
    """Finished matches for the given leagues over the history window."""
    leagues = [c for c in (leagues or list(config.LEAGUES))
               if config.LEAGUES[c].kind in ("main", "extra")]
    start = current_season_start(now)
    jobs = []
    for code in leagues:
        lg = config.LEAGUES[code]
        if lg.kind == "main":
            for year in range(start - config.HISTORY_SEASONS, start + 1):
                jobs.append((code, season_code(year), year < start))
        else:
            jobs.append((code, None, False))

    def fetch(job):
        code, sc, forever = job
        if sc is None:
            return _normalise_extra(_read_csv(_download(f"new/{code}.csv")), code)
        text = _download(f"mmz4281/{sc}/{code}.csv", cacheable_forever=forever)
        return _normalise_main(_read_csv(text), code, sc)

    with ThreadPoolExecutor(max_workers=8) as pool:
        frames = list(pool.map(fetch, jobs))
    frames = [f for f in frames if not f.empty]
    if not frames:
        return pd.DataFrame(columns=COLUMNS)
    df = pd.concat(frames, ignore_index=True)
    cutoff = pd.Timestamp(datetime(start - config.HISTORY_SEASONS, 7, 1), tz="UTC")
    df = df[(df["kickoff"] >= cutoff) & df["hg"].notna() & df["ag"].notna()]
    return df.sort_values("kickoff").reset_index(drop=True)


def load_fixtures(leagues: list[str] | None = None) -> pd.DataFrame:
    """Upcoming matches with market odds (football-data refreshes Tue and Fri)."""
    wanted = set(leagues or config.LEAGUES)
    frames = []
    main = _read_csv(_download("fixtures.csv"))
    if not main.empty and "Div" in main.columns:
        for code, part in main.groupby("Div"):
            if code in wanted and code in config.LEAGUES:
                frames.append(_normalise_main(part.reset_index(drop=True), code, ""))
    extra = _read_csv(_download("new_league_fixtures.csv"))
    if not extra.empty and "Country" in extra.columns:
        for country, part in extra.groupby("Country"):
            code = config.EXTRA_BY_COUNTRY.get(str(country).strip())
            if code and code in wanted:
                frames.append(_normalise_extra(part.reset_index(drop=True), code))
    frames = [f for f in frames if not f.empty]
    if not frames:
        return pd.DataFrame(columns=COLUMNS)
    df = pd.concat(frames, ignore_index=True)
    df["hg"] = np.nan
    df["ag"] = np.nan
    return df.sort_values("kickoff").reset_index(drop=True)
