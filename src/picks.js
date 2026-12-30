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
  // Two results in one game: "+" = both must happen, "/" = either one is enough.
  '1+O1.5': ['1 & Over 1.5', 'Home win and over 1.5 goals'],
  '2+O1.5': ['2 & Over 1.5', 'Away win and over 1.5 goals'],
  '1+O2.5': ['1 & Over 2.5', 'Home win and over 2.5 goals'],
  '2+O2.5': ['2 & Over 2.5', 'Away win and over 2.5 goals'],
  '12+O2.5': ['12 & Over 2.5', 'Either team wins and over 2.5 goals'],
  '1/O2.5': ['1 or Over 2.5', 'Home win or over 2.5 goals'],
  '2/O2.5': ['2 or Over 2.5', 'Away win or over 2.5 goals'],
  '12/O2.5': ['12 or Over 2.5', 'Either team wins or over 2.5 goals'],
};
const TARGET_MARKETS = ['1', '2', 'O2.5', ...Object.keys(MARKETS).filter((m) => /[+/]/.test(m))];
const SAFE_MARKETS = ['1X', 'X2', 'O1.5', 'H0.5', 'A0.5', 'U3.5', '1', '2'];

function thresholds() {
  const t = data.meta().thresholds || {};
  return { superAcca: t.super_acca ?? 0.7, safest: t.safest ?? 0.8, rollover: t.rollover ?? 0.9 };
}

// The usual price for a chance like this. Lists choose picks with this, never with real odds.
function estPrice(p, mk) {
  const prob = p.probs[mk] || 0;
  return prob > 0 ? Math.round((1 + (1 / prob - 1) * BOOKIE_CUT) * 100) / 100 : 0;
}

// The price to show: the bookmaker's when the feed has it, otherwise our estimate.
function price(p, mk) {
  if (p.odds && p.odds[mk]) return { odds: p.odds[mk], real: REAL_PRICE.has(mk) };
  return { odds: estPrice(p, mk), real: false };
}

function leg(p, mk) {
  const { odds, real } = price(p, mk);
  return { match_id: p.id, league: p.league, home: p.home, away: p.away, kickoff: p.kickoff,
    local_day: p.local_day, local_time: p.local_time, home_country: p.home_country, away_country: p.away_country, market: mk, label: MARKETS[mk][1],
    short: MARKETS[mk][0], prob: p.probs[mk], odds, odds_real: real, est: estPrice(p, mk) };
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
    const options = SAFE_MARKETS.filter((m) => p.probs[m] !== undefined && estPrice(p, m) >= minOdds);
    if (!options.length) continue;
    const mk = options.reduce((a, b) => (p.probs[b] > p.probs[a] ? b : a));
    if (p.probs[mk] >= min) cands.push(leg(p, mk));
  }
  const legs = cands.sort((a, b) => b.prob - a.prob).slice(0, size);
  return combine(legs, 'Safest Acca', legs.length === size ? '' : `Only ${legs.length} leg(s) reached ${Math.round(min * 100)}%+.`);
}

// Try every combination of legs from different matches (one leg per match); keep slips whose
// total odds land in [lo, hi]; rank by the chance every leg wins; return slips on different games.
function bestSlips(perMatch, [minLegs, maxLegs], [lo, hi], name, options = 3, maxMatches = 14) {
  perMatch = perMatch.filter((l) => l.length).sort((a, b) => b[0].prob - a[0].prob).slice(0, maxMatches);
  const slips = [];
  const walk = (start, chosen) => {
    if (chosen.length >= minLegs) {
      const odds = chosen.reduce((x, l) => x * (l.est || l.odds), 1);
      if (odds >= lo && odds <= hi) slips.push({ prob: chosen.reduce((x, l) => x * l.prob, 1), legs: chosen });
    }
    if (chosen.length === maxLegs) return;
    for (let i = start; i < perMatch.length; i++) for (const l of perMatch[i]) walk(i + 1, [...chosen, l]);
  };
  walk(0, []);
  slips.sort((a, b) => (b.prob - a.prob) || (a.legs.length - b.legs.length));
  const chosen = [];
  const used = new Set();
  for (const s of slips) {
    const ids = s.legs.map((l) => l.match_id);
    if (chosen.length && ids.some((id) => used.has(id))) continue;
    chosen.push(combine(s.legs, `${name} option ${chosen.length + 1}`));
    ids.forEach((id) => used.add(id));
    if (chosen.length === options) break;
  }
  return chosen;
}

function combosConfig() {
  const c = data.meta().combos || {};
  return { win: c.win || { odds: [2, 4], legs: [2, 4], min_prob: 0.55 },
    scorer: c.scorer || { odds: [2.5, 6], legs: [2, 3], min_prob: 0.35 } };
}

// Straight wins only (home or away), most likely 2-4 game slip at total odds 2.00-4.00.
function winCombo(preds, options = 3) {
  const c = combosConfig().win;
  const perMatch = preds.filter((p) => p.quality >= 0.4)
    .map((p) => ['1', '2'].filter((m) => (p.probs[m] || 0) >= c.min_prob).map((m) => leg(p, m)));
  return { slips: bestSlips(perMatch, c.legs, c.odds, 'Win combo', options), odds_range: c.odds, legs_range: c.legs };
}

// About 2 or 3 odds from as few games as possible. Mirrors target_slip() in engine/matchmind/picks.py.
const TARGETS = { 2: { name: '2 Odds', odds: [1.9, 2.3], legs: [1, 2], min_prob: 0.5 }, 3: { name: '3 Odds', odds: [2.9, 3.6], legs: [1, 3], min_prob: 0.45 } };
function targetSlip(preds, target, options = 3) {
  const t = ((data.meta().combos || {}).targets || TARGETS)[target];
  const perMatch = preds.filter((p) => p.quality >= 0.4)
    .map((p) => TARGET_MARKETS.filter((m) => (p.probs[m] || 0) >= t.min_prob).map((m) => leg(p, m))
      .sort((a, b) => b.prob - a.prob).slice(0, 4));
  return { name: t.name, slips: bestSlips(perMatch, t.legs, t.odds, t.name, options), odds_range: t.odds, legs_range: t.legs };
}

// Games from separate days in one slip: the safest pick of each day in turn, until the odds are reached.
// Mirrors long_shot() in engine/matchmind/picks.py.
const LONG_MARKETS = ['1', '2', '1X', 'X2', 'O1.5', 'O2.5', 'U2.5', 'BTTS', 'NG'];
const LONG_SHOTS = { 5: { name: 'Long Shot 5', odds: 5, min_leg: 1.5, min_prob: 0.5, max_legs: 10 }, 10: { name: 'Long Shot 10', odds: 10, min_leg: 1.5, min_prob: 0.5, max_legs: 10 } };
const longShotDays = () => (data.meta().combos || {}).long_shot_days || 7;
function longShot(leagues, size) {
  const t = ((data.meta().combos || {}).long_shots || LONG_SHOTS)[size];
  const byDay = {};
  for (const p of upcoming(leagues, longShotDays())) {
    if (p.quality < 0.4 || Date.parse(p.kickoff) <= Date.now()) continue;
    const options = LONG_MARKETS.filter((m) => (p.probs[m] || 0) >= t.min_prob && estPrice(p, m) >= t.min_leg);
    if (options.length) (byDay[p.local_date] = byDay[p.local_date] || []).push(leg(p, options.reduce((a, b) => (p.probs[b] > p.probs[a] ? b : a))));
  }
  const days = Object.keys(byDay).sort().map((d) => byDay[d].sort((a, b) => b.prob - a.prob));
  const legs = [], teams = new Set();
  let est = 1;
  for (let turn = 0; turn < Math.max(0, ...days.map((d) => d.length)); turn++) {
    for (const l of days.filter((d) => d.length > turn).map((d) => d[turn]).sort((a, b) => b.prob - a.prob)) {
      if (est >= t.odds || legs.length >= t.max_legs || teams.has(l.home) || teams.has(l.away)) continue;
      legs.push(l); teams.add(l.home); teams.add(l.away);
      est *= l.est || l.odds;
    }
  }
  const ok = est >= t.odds && new Set(legs.map((l) => l.local_day)).size >= 2;
  return combine(ok ? legs.sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff)) : [], t.name, ok ? '' : 'Not enough games on separate days yet.');
}

// Anytime goalscorers from different games.
function scorerCombo(preds, options = 3) {
  const c = combosConfig().scorer;
  const perMatch = preds.filter((p) => p.quality >= 0.4)
    .map((p) => (p.scorers || []).filter((l) => l.prob >= c.min_prob).slice(0, 2));
  return { slips: bestSlips(perMatch, c.legs, c.odds, 'Scorer combo', options), odds_range: c.odds, legs_range: c.legs };
}

function topBuilders(preds, n = 6) {
  return preds.filter((p) => p.quality >= 0.4).flatMap((p) => (p.builders || []).slice(0, 1))
    .sort((a, b) => b.prob - a.prob).slice(0, n);
}

function topScorers(preds, n = 12) {
  return preds.filter((p) => p.quality >= 0.4).flatMap((p) => (p.scorers || []).slice(0, 2))
    .sort((a, b) => b.prob - a.prob).slice(0, n);
}

const ROLLOVER_MARKETS = ['O0.5', 'O1.5', '1X', 'X2', 'H0.5', 'A0.5', 'U3.5', '12', '1', '2'];

// Best 2-4 leg slip with combined odds 1.30-1.50, ranked by the chance every leg wins.
// Mirrors rollover() in engine/matchmind/picks.py.
function rollover(preds, options = 3) {
  const t = data.meta().thresholds || {};
  const [lo, hi] = t.rollover_odds || [1.3, 1.5];
  const [minLegs, maxLegs] = t.rollover_legs || [2, 4];
  const minProb = t.rollover ?? 0.8;
  let perMatch = [];
  for (const p of preds) {
    if (p.quality < 0.4) continue;
    const legs = ROLLOVER_MARKETS.filter((m) => (p.probs[m] || 0) >= minProb && estPrice(p, m) > 1)
      .map((m) => leg(p, m)).sort((a, b) => b.prob - a.prob).slice(0, 3);
    if (legs.length) perMatch.push(legs);
  }
  const chosen = bestSlips(perMatch, [minLegs, maxLegs], [lo, hi], 'Rollover', options);
  const survival = {};
  if (chosen.length) for (const d of [3, 5, 7, 10, 14]) survival[d] = Math.pow(chosen[0].combined_prob, d);
  return { slips: chosen, survival, odds_range: [lo, hi], legs_range: [minLegs, maxLegs] };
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

// Plain-English description of a pick, with team names.
function plain(l) {
  const h = l.home, a = l.away;
  if (String(l.market).startsWith('SC:')) return `${l.player} to score${l.team ? ` (${l.team})` : ''}`;
  if (String(l.market).startsWith('BB:')) return `${l.team} win & ${l.player} scores`;
  return ({
    '1': `${h} to win`, '2': `${a} to win`, X: 'Draw',
    '1X': `${h} win or draw`, X2: `${a} win or draw`, '12': 'Either team wins (no draw)',
    'O0.5': 'At least 1 goal in the match', 'O1.5': '2 or more goals', 'O2.5': '3 or more goals',
    'O3.5': '4 or more goals', 'U1.5': '1 goal or none', 'U2.5': '2 goals or fewer', 'U3.5': '3 goals or fewer',
    BTTS: 'Both teams score', NG: 'At least one team fails to score',
    'H0.5': `${h} score at least once`, 'A0.5': `${a} score at least once`,
    '1+O1.5': `${h} to win and 2 or more goals`, '2+O1.5': `${a} to win and 2 or more goals`,
    '1+O2.5': `${h} to win and 3 or more goals`, '2+O2.5': `${a} to win and 3 or more goals`,
    '12+O2.5': 'Either team wins and 3 or more goals',
    '1/O2.5': `${h} to win or 3 or more goals (either is enough)`, '2/O2.5': `${a} to win or 3 or more goals (either is enough)`,
    '12/O2.5': 'Either team wins or 3 or more goals (loses only on 0-0 or 1-1)',
  })[l.market] || l.label;
}
// What to look for on a betting site.
const BOOKIE = {
  '1': 'Match result: 1 (home)', '2': 'Match result: 2 (away)', X: 'Match result: X (draw)',
  '1X': 'Double chance: 1X', X2: 'Double chance: X2', '12': 'Double chance: 12',
  'O0.5': 'Total goals: Over 0.5', 'O1.5': 'Total goals: Over 1.5', 'O2.5': 'Total goals: Over 2.5',
  'O3.5': 'Total goals: Over 3.5', 'U1.5': 'Total goals: Under 1.5', 'U2.5': 'Total goals: Under 2.5',
  'U3.5': 'Total goals: Under 3.5', BTTS: 'Both teams to score: Yes (GG)', NG: 'Both teams to score: No (NG)',
  'H0.5': 'Home team total goals: Over 0.5', 'A0.5': 'Away team total goals: Over 0.5',
  '1+O1.5': '1X2 & Over/Under 1.5: 1 & Over', '2+O1.5': '1X2 & Over/Under 1.5: 2 & Over',
  '1+O2.5': '1X2 & Over/Under 2.5: 1 & Over', '2+O2.5': '1X2 & Over/Under 2.5: 2 & Over',
  '12+O2.5': 'Double chance & Over/Under 2.5: 12 & Over',
  '1/O2.5': '1X2 or Over/Under 2.5: 1 or Over', '2/O2.5': '1X2 or Over/Under 2.5: 2 or Over',
  '12/O2.5': 'Double chance or Over/Under 2.5: 12 or Over',
};
const bookie = (l) => {
  if (String(l.market).startsWith('SC:')) return `Anytime goalscorer: ${l.player}`;
  if (String(l.market).startsWith('BB:')) return `Bet builder: ${l.team} to win + ${l.player} anytime scorer`;
  return BOOKIE[l.market] || l.short;
};
// "about 8 in 10"
function inTen(p) {
  if (p >= 0.945) return `about ${Math.min(19, Math.round(p * 20))} in 20`;
  return `about ${Math.max(1, Math.min(9, Math.round(p * 10)))} in 10`;
}

const FLAGS = {
  England: '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
  Scotland: '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}',
  Wales: '\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}',
  Europe: '🇪🇺',
};
const ISO = { Germany: 'DE', Italy: 'IT', Spain: 'ES', France: 'FR', Netherlands: 'NL', Belgium: 'BE', Portugal: 'PT',
  Turkey: 'TR', Greece: 'GR', Argentina: 'AR', Austria: 'AT', Brazil: 'BR', China: 'CN', Denmark: 'DK', Finland: 'FI',
  Ireland: 'IE', Japan: 'JP', Mexico: 'MX', Norway: 'NO', Poland: 'PL', Romania: 'RO', Russia: 'RU', Sweden: 'SE',
  Switzerland: 'CH', USA: 'US', 'Czech Republic': 'CZ', Azerbaijan: 'AZ', Croatia: 'HR', Ukraine: 'UA', Serbia: 'RS',
  Slovakia: 'SK', Kazakhstan: 'KZ', Cyprus: 'CY', Monaco: 'MC', Hungary: 'HU', Bulgaria: 'BG', Israel: 'IL',
  Slovenia: 'SI', Moldova: 'MD' };
function flag(country) {
  if (FLAGS[country]) return FLAGS[country];
  const iso = ISO[country];
  return iso ? String.fromCodePoint(...[...iso].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : '';
}

const LUCK = 'LINCOLN WISHES YOU ALL THE LUCK';

// A slip as plain text for WhatsApp (WhatsApp shows *text* in bold).
function slipText(acca) {
  const lines = [`🎯 *${acca.name}* · MatchMind`, ''];
  acca.legs.forEach((l, i) => {
    lines.push(`${i + 1}. ${l.home} v ${l.away}${l.local_day ? ` (${l.local_day} ${l.local_time || ''})`.replace(' )', ')') : ''}`);
    lines.push(`   ✅ ${plain(l)} · ${Math.round(l.prob * 100)}%`);
    lines.push(`   Bet: ${bookie(l)} @${Number(l.odds).toFixed(2)}${l.odds_real ? '' : ' (est.)'}`);
  });
  lines.push('', `*Total odds: ${acca.combined_odds.toFixed(2)}*${acca.all_odds_real ? '' : ' (est.)'}`,
    `Chance all land: ${Math.round(acca.combined_prob * 100)}%`, '', `🍀 _${LUCK}_ 🍀`);
  if (!acca.all_odds_real) lines.push('(est.) = estimated odds: check your bookmaker');
  return lines.join('\n');
}

// Compact data for drawing the slip picture in the browser.
function slipData(acca) {
  return { name: acca.name, odds: acca.combined_odds, real: acca.all_odds_real, prob: acca.combined_prob, luck: LUCK,
    legs: acca.legs.map((l) => ({ m: `${l.home} v ${l.away}`, p: plain(l), b: bookie(l), pr: l.prob,
      o: Number(l.odds).toFixed(2) + (l.odds_real ? '' : '*'), t: `${l.local_day || ''} ${l.local_time || ''}`.trim(),
      lg: (leagueInfo(l.league) || {}).name || '' })) };
}

module.exports = { LUCK, slipText, slipData, plain, bookie, inTen, flag, longShot, longShotDays, targetSlip, estPrice, winCombo, scorerCombo, topBuilders, topScorers, bestSlips, MARKETS, TZ, upcoming, today, findMatch, superAcca, safestAcca, rollover, accaOfDay,
  valueBets, leagueInfo, defaultLeagues, validLeagues, combine, price, leg, localDate };
