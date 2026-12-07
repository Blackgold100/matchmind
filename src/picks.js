// Pick lists built from the engine's predictions for whichever leagues a reader follows.
// The rules mirror engine/matchmind/picks.py so the site, the bot and the track record agree.
const data = require('./data');

const TZ = process.env.SITE_TIMEZONE || 'Africa/Lagos';
const REAL_PRICE = new Set(['1', 'X', '2', 'O2.5', 'U2.5']);
const BOOKIE_CUT = 0.85; // bookmakers keep ~15% of the fair "profit" part on unpriced markets

const MARKETS = {
  '1': ['1', 'Home win'], X: ['X', 'Draw'], '2': ['2', 'Away win'],
  '1X': ['1X', 'Home or draw'], X2: ['X2', 'Away or draw'], '12': ['12', 'Either team wins'],
  'O0.5': ['Over 0.5', 'At least 1 goal'], 'O1.5': ['Over 1.5', 'Over 1.5 goals'],
  'O2.5': ['Over 2.5', 'Over 2.5 goals'], 'U2.5': ['Under 2.5', 'Under 2.5 goals'],
  'U3.5': ['Under 3.5', 'Under 3.5 goals'], BTTS: ['GG', 'Both teams score'],
  NG: ['NG', 'Not both teams score'], 'H0.5': ['Home Over 0.5', 'Home team scores'],
  'A0.5': ['Away Over 0.5', 'Away team scores'],
};
const SAFE_MARKETS = ['1X', 'X2', 'O1.5', 'H0.5', 'A0.5', 'U3.5', '1', '2'];

function thresholds() {
  const t = data.meta().thresholds || {};
  return { superAcca: t.super_acca ?? 0.7, safest: t.safest ?? 0.8, rollover: t.rollover ?? 0.9 };
}

function price(p, mk) {
  if (p.odds && p.odds[mk]) return { odds: p.odds[mk], real: REAL_PRICE.has(mk) };
  const prob = p.probs[mk] || 0;
  return { odds: prob > 0 ? Math.round((1 + (1 / prob - 1) * BOOKIE_CUT) * 100) / 100 : 0, real: false };
}

function leg(p, mk) {
  const { odds, real } = price(p, mk);
  return { match_id: p.id, league: p.league, home: p.home, away: p.away, kickoff: p.kickoff,
    local_day: p.local_day, local_time: p.local_time, market: mk, label: MARKETS[mk][1],
    short: MARKETS[mk][0], prob: p.probs[mk], odds, odds_real: real };
}

const localDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);

function upcoming(leagues, days) {
  const now = Date.now();
  const from = now - 2 * 3600e3;
  const to = days ? now + days * 86400e3 : Infinity;
  const set = leagues && leagues.length ? new Set(leagues) : null;
  return data.predictions()
    .filter((p) => { const t = Date.parse(p.kickoff); return t >= from && t <= to && (!set || set.has(p.league)); })
    .sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
}

// Today's games; if none are left today, the next day that has games.
function today(leagues) {
  const preds = upcoming(leagues);
  if (!preds.length) return [];
  const t = localDate(new Date());
  const todays = preds.filter((p) => p.local_date === t);
  if (todays.length) return todays;
  return preds.filter((p) => p.local_date === preds[0].local_date);
}

function findMatch(query) {
  const words = query.toLowerCase().replace(/\b(vs?|v)\b/g, ' ').split(/\s+/).filter(Boolean);
  let best = null, score = 0;
  for (const p of upcoming()) {
    const name = `${p.home} ${p.away}`.toLowerCase();
    const s = words.filter((w) => name.includes(w)).length;
    if (s > score) { best = p; score = s; }
  }
  return best;
}

function combine(legs, name, note = '') {
  const prob = legs.reduce((a, l) => a * l.prob, 1);
  const odds = legs.reduce((a, l) => a * l.odds, 1);
  return { name, legs, size: legs.length, combined_prob: legs.length ? prob : 0,
    combined_odds: legs.length ? Math.round(odds * 100) / 100 : 0,
    all_odds_real: legs.every((l) => l.odds_real), value: legs.length > 0 && prob * odds > 1, note };
}

function superAcca(preds, maxLegs = 10, minLegs = 8) {
  const min = thresholds().superAcca;
  const byLeague = {};
  for (const p of preds) {
    const bp = p.best_pick;
    if (p.quality < 0.4 || !bp || bp.prob < min) continue;
    if (!byLeague[p.league] || bp.prob > byLeague[p.league].prob) byLeague[p.league] = { ...bp, local_day: p.local_day, local_time: p.local_time };
  }
  const legs = Object.values(byLeague).sort((a, b) => b.prob - a.prob).slice(0, maxLegs);
  const note = legs.length < minLegs
    ? `Only ${legs.length} league(s) had a pick at ${Math.round(min * 100)}%+ in this window. Follow more leagues or wait for more fixtures.` : '';
  const acca = combine(legs, 'Super Acca', note);
  acca.split = legs.length >= 6 ? [combine(legs.filter((_, i) => i % 2 === 0), 'Split A'), combine(legs.filter((_, i) => i % 2 === 1), 'Split B')] : [];
  return acca;
}

function safestAcca(preds, size = 5, minOdds = 1.1) {
  const min = thresholds().safest;
  const cands = [];
  for (const p of preds) {
    if (p.quality < 0.4) continue;
    const options = SAFE_MARKETS.filter((m) => p.probs[m] !== undefined && price(p, m).odds >= minOdds);
    if (!options.length) continue;
    const mk = options.reduce((a, b) => (p.probs[b] > p.probs[a] ? b : a));
    if (p.probs[mk] >= min) cands.push(leg(p, mk));
  }
  const legs = cands.sort((a, b) => b.prob - a.prob).slice(0, size);
  return combine(legs, 'Safest Acca', legs.length === size ? '' : `Only ${legs.length} leg(s) reached ${Math.round(min * 100)}%+.`);
}

function rollover(preds, n = 6) {
  const min = thresholds().rollover;
  const cands = preds.filter((p) => p.quality >= 0.4 && (p.probs['O0.5'] || 0) >= min)
    .sort((a, b) => (b.probs['O0.5'] - a.probs['O0.5']) || ((b.xg_home + b.xg_away) - (a.xg_home + a.xg_away)));
  const singles = cands.slice(0, n).map((p) => leg(p, 'O0.5'));
  const survival = {};
  if (singles.length) for (const d of [3, 5, 7, 10, 14]) survival[d] = Math.pow(singles[0].prob, d);
  return { singles, double: singles.length >= 2 ? combine(singles.slice(0, 2), 'Rollover double') : null, survival };
}

function accaOfDay(preds, size = 4) {
  const legs = preds.filter((p) => p.best_pick && p.quality >= 0.4).map((p) => p.best_pick)
    .sort((a, b) => b.prob - a.prob).slice(0, size);
  return combine(legs, 'Acca of the day');
}

function valueBets(preds) {
  return preds.flatMap((p) => p.value || []).sort((a, b) => b.edge - a.edge);
}

function leagueInfo(code) {
  return data.leagues().leagues.find((l) => l.code === code) || { code, name: code, flag: '', country: '' };
}

function defaultLeagues() { return data.leagues().default || []; }
function validLeagues(codes) {
  const known = new Set(data.leagues().leagues.map((l) => l.code));
  return (codes || []).filter((c) => known.has(c));
}

module.exports = { MARKETS, TZ, upcoming, today, findMatch, superAcca, safestAcca, rollover, accaOfDay,
  valueBets, leagueInfo, defaultLeagues, validLeagues, combine, price, leg, localDate };
