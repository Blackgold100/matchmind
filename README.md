# MatchMind

Football predictions for you and your friends: a website and a Telegram bot, running free on Vercel and GitHub, like the *Nobody Is the Problem* book site.

## What it does

| Feature | Website | Telegram |
| --- | --- | --- |
| Win/draw/loss chances, goals markets, likely scores, form and a best pick for every game | **Fixtures**, match pages | `/today`, `/match arsenal chelsea` |
| **Long shots**: the strongest pick of each day over the next week, about 5 or 10 odds. Every other slip uses one day's games only | **Long shots** | `/longshot` |
| **Super Acca**: strongest pick from each of your leagues (70%+ each), up to 10 legs, with a split into two smaller accas | **Super Acca** | `/superacca` |
| **Safest Acca**: the most likely leg in each game that still pays 1.10+ (80%+ each), 3–8 legs | **Safest Acca** | `/safest`, `/safest 3` |
| **Rollover**: the safest 2–4 game slip with total odds of 1.30–1.50, found by testing every combination of today's safe picks (each 80%+), plus two backups on different games | **Rollover** | `/rollover` |
| **2 & 3 Odds**: the most likely slip at about 2 odds (1–2 games) or 3 odds (1–3 games), from straight wins, over 2.5 and two-in-one bets (*home win and over 2.5*, *either team wins or over 2.5*) | **2 & 3 Odds** | `/odds2`, `/odds3` |
| **Why, and what could go wrong**: home/away records, runs, shots on target, short rest and how often the pick has landed for both teams | Match pages | `/match arsenal chelsea` |
| **UEFA Picks**: Champions League games rated across leagues (league strength learned from three seasons of European results) | **UEFA Picks** | `/uefa` |
| **Win combo**: 2–4 straight wins (no draws or goals markets) at total odds 2.00–4.00, most likely combination first | **Combos & scorers** | `/combos` |
| **Goalscorer combo**: 2–3 anytime scorers from different games at total odds 2.50–6.00, plus bet builders (team wins and its top scorer scores) | **Combos & scorers** | `/combos`, `/scorers` |
| **Results**: every slip saved before kick-off and marked won only if every game lands | **Results** | `/results` |
| **Track record**: every pick is logged before kick-off and marked won or lost afterwards | **Track record** | `/track` |
| **League picker**: 38 leagues; each browser and each Telegram chat chooses its own | **My leagues** | `/leagues` |
| **Morning digest**: top 5 picks at about 09:00, plus the Super Acca on Fridays and Saturdays | — | `/digest on` / `off` |

Default leagues: Premier League, Bundesliga, La Liga, Serie A, Süper Lig, Liga Portugal, Scottish Premiership, Eredivisie, Danish Superliga, Romanian SuperLiga and Argentina's Liga Profesional. Croatia HNL, Serbia SuperLiga and the Eerste Divisie are not in the free data feed.

## How it fits together

```
football-data.co.uk  ──►  GitHub Actions (twice a day)  ──►  /data/*.json committed to this repo
   (free, no key)          runs the Python model in engine/            │
                                                                       ▼
                                          Vercel redeploys: website + Telegram bot (webhook)
```

- **engine/** is the Python model. GitHub Actions runs it at 06:30 and 17:30 Lagos time, writes fresh predictions and the track record to `data/`, and commits them. Nothing runs on your computer.
- **server.js** is the website and the Telegram bot in one Express app on Vercel. Telegram sends each message to `/api/telegram`, so the bot is online whenever the site is.
- **Neon Postgres** (optional, as on the book site) remembers each Telegram chat's leagues and digest setting.

## Set up (one time)

### 1. Create the Telegram bot
1. In Telegram, open **@BotFather** and send `/newbot`.
2. Give it a name (e.g. *MatchMind Picks*) and a username ending in `bot` (e.g. `zeeb_matchmind_bot`).
3. BotFather replies with a **token** like `7012345678:AAH...`. Copy it and keep it private.

### 2. Deploy on Vercel
1. At **vercel.com/new**, choose **Import Git Repository** and pick **matchmind**. Leave the framework as detected (Express) and the build settings empty.
2. Before deploying, open **Environment Variables** and add:

   | Name | Value |
   | --- | --- |
   | `TELEGRAM_BOT_TOKEN` | the token from BotFather |
   | `TELEGRAM_BOT_USERNAME` | the bot's username without `@` |
   | `ADMIN_KEY` | any long random text you make up (protects the setup page) |

3. Click **Deploy**. When it finishes, note your address, e.g. `https://matchmind.vercel.app`.
4. Optional but recommended: **Storage → Create Database → Neon (Postgres)**, connect it to the project for all environments, then **Deployments → ⋯ → Redeploy**. Without it, every chat uses the default leagues and the morning digest is off.

### 3. Connect the bot
1. Open `https://YOUR-SITE.vercel.app/admin/telegram?key=YOUR_ADMIN_KEY`.
2. Check that the token shows **Set** and predictions are loaded, then press **Connect the bot to this site**.
3. You should see **Webhook: connected** and **Command menu: set**.
4. In Telegram, open your bot and send `/start`, then `/today`.
5. For friends: add the bot to your group (group info → Add members → search the bot's username). In the group, send `/leagues` to choose the group's leagues.

### 4. Turn on the twice-daily updates
1. In this repo on GitHub, open **Actions**. If asked, click **I understand my workflows, go ahead and enable them**.
2. Open **Update predictions → Run workflow** once to test it. In about 2 minutes a commit called *Update predictions…* appears, and Vercel redeploys with fresh data.
3. After that it runs by itself every day.

If Vercel does not redeploy after the bot's commits: in Vercel open **Settings → Git → Deploy Hooks**, create a hook for `main`, copy its URL, and in GitHub add it under **Settings → Secrets and variables → Actions → New repository secret** as `VERCEL_DEPLOY_HOOK`.

## Things to know

- **Fixtures arrive in batches.** football-data.co.uk adds weekend games on Friday afternoon and midweek games on Tuesday afternoon. With `FOOTBALL_DATA_ORG_KEY` set, the big leagues show up days earlier from football-data.org; those games have no odds until football-data.co.uk adds them, so the prices shown for them are estimates.
- **Odds marked `*` are estimates.** The feed has real prices only for 1X2 and Over/Under 2.5; other markets show the fair price minus a typical bookmaker margin. Check your bookmaker before staking.
- **The morning digest** uses Vercel Cron (`vercel.json`). On the free Hobby plan it runs once a day and can arrive any time within the 09:00 hour.
- **Vercel plan:** the free Hobby plan is for personal, non-commercial use, which fits a tool for you and your friends. Selling tips through it would need Vercel Pro.

## How the model works

1. **Dixon-Coles goal model per league** (`engine/matchmind/model.py`): attack and defence ratings for every team plus home advantage, fitted on the last three seasons with recent games weighted more. The rating blends goals (25–50%), shots on target (50%, where the feed has them) and expected goals (25%, where the feed has them).
2. **No bookmaker prices in the analysis.** Odds never change a chance or decide a pick. They only show what a slip would pay.
3. **Calibration** (`calibrate.py`): every league-game chance is corrected against the backtest so "90%" means about 90%. Nothing is rated above 96%.

### Backtest (walk-forward, 29,608 games in 37 leagues, Aug 2024 – Dec 2026)

Every game was predicted using only results before it. Pick lists were judged on games the calibration had not seen (Oct 2025 – Dec 2026).

| List | Won | Expected |
| --- | --- | --- |
| At least 1 goal, 90%+ | 12,611 / 13,443 (94%) | 93% |
| Safest Acca legs (80%+) | 5,674 / 6,584 (86%) | 84% |
| Super Acca legs (70%+) | 10,056 / 12,858 (78%) | 76% |
| 2 Odds slips, one a day | 147 / 280 (53%) | 48% |
| 3 Odds slips, one a day | 86 / 269 (32%) | 30% |
| Value bets, all markets | −10% return over 18,266 bets (switched off) | — |

A high hit rate is not the same as profit. At realistic bookmaker prices the safest single legs still lost about 4–5% of stakes in testing. For reference, the model alone calls 48.9% of match results right and bookmaker prices alone 50.8%.

## Working on it locally

```bash
npm install
npm start                       # website on http://localhost:3000
npm test                        # 13 checks: pages, league cookie, acca maths, 2 & 3 odds, bot commands, webhook security

cd engine
pip install -r requirements.txt
python -m unittest discover tests   # engine checks
python -m matchmind export      # refresh /data now
python -m matchmind backtest    # re-test the model and refit calibration (~5 min)
```

Thresholds (70% Super Acca, 80% Safest, Rollover legs 80%+ at 1.30–1.50 total odds, 2 & 3 Odds ranges) are in `engine/matchmind/config.py`. If you add a page template, add it to `src/views-manifest.js` so Vercel bundles it.

| Setting | Where | Meaning |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | Vercel | From @BotFather |
| `TELEGRAM_BOT_USERNAME` | Vercel | Shown on the website's Telegram page |
| `ADMIN_KEY` | Vercel | Protects `/admin/telegram` |
| `DATABASE_URL` | Vercel (Neon adds it) | Per-chat leagues and the digest |
| `PUBLIC_URL` | Vercel, optional | Adds "open on the website" links to bot messages |
| `CRON_SECRET` | Vercel, optional | Vercel sends it to the digest cron |
| `SITE_TIMEZONE` | Vercel, optional | Default `Africa/Lagos` |
| `VERCEL_DEPLOY_HOOK` | GitHub secret, optional | Forces a redeploy after each data update |
| `FOOTBALL_DATA_ORG_KEY` | GitHub secret, recommended | Free key from football-data.org: fixtures days ahead for EPL, Championship, Bundesliga, Serie A, La Liga, Ligue 1, Eredivisie, Liga Portugal and Brazil |

## Live results

`src/live.js` fills in anything still waiting on the Results page and in `/results` from ESPN's public scoreboard, normally within a few minutes of full time. The page refreshes itself every minute while games are on. The update workflow saves the same results with `src/settle.js` before the engine runs. The feed is free, needs no key and is unofficial, so it could change; if it fails, the site shows the last saved results. It doesn't cover Romania, Poland, Switzerland or Scottish Leagues One and Two.

## SportyBet codes

Make the code on SportyBet, then post it at `/admin/codes?key=YOUR_ADMIN_KEY` or in Telegram (`/admin YOUR_ADMIN_KEY` once in a private chat, then `/setcode BC1234 odds2 20:30`). It shows on the home page, `/codes` and the bot's `/codes`, and disappears at the first kick-off. Needs the database.

## Goalscorers

`engine/matchmind/players.py` uses football-data.org's free season scorer lists. A player's chance to score = how often he plays × (1 − e^(−his share of his team's league goals × his team's expected goals)). Bet builders work this out inside the predicted score grid. Scorer picks are settled by comparing the player's season tally before and after the match (voided if his team played another league game in between). Champions League scorer picks are settled the same way using the Champions League scorer list. Player shots on target are not offered: no free source publishes them.

## UEFA Picks

`engine/matchmind/uefa.py` puts teams from different leagues on one scale. Domestic ratings come from each league's model; the strength of each league is learned from Champions League results (two past seasons plus this one) and pulled toward a prior based on UEFA's country ranking. Teams from countries the free data doesn't cover are rated from European results alone and marked *limited data*. In a test on this season's 90 games (predicted using only earlier games) the favourite won 68% of the time, and the log loss was 0.83 against 1.00 for a fixed-rate baseline. The Europa and Conference Leagues need football-data.org's paid plan.

## Not built yet

- Booking-code conversion to SportyBet, Bet9ja and football.com (needs a paid converter API key).
- Friends' leaderboard and personal bet tracker.
- Croatia HNL, Serbia SuperLiga and Eerste Divisie (need a paid data feed).

Bet only what you can afford to lose.
