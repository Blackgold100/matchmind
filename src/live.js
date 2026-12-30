// Live scores for the Results page and the bot's /results.
// The Python engine settles picks for good when it runs (every couple of hours). In between, this
// reads ESPN's public scoreboard and fills in anything still waiting, so a result shows within
// about a minute of full time. Nothing is saved here, and if the feed is down the page simply
// shows the last saved results.
const API = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
// Not in the feed: Romania, Poland, Switzerland, Scottish Leagues One and Two (the engine settles those).
const SLUGS = {
  E0: 'eng.1', E1: 'eng.2', E2: 'eng.3', E3: 'eng.4', EC: 'eng.5', SC0: 'sco.1', SC1: 'sco.2',
  D1: 'ger.1', D2: 'ger.2', I1: 'ita.1', I2: 'ita.2', SP1: 'esp.1', SP2: 'esp.2', F1: 'fra.1', F2: 'fra.2', N1: 'ned.1',
  B1: 'bel.1', P1: 'por.1', T1: 'tur.1', G1: 'gre.1', ARG: 'arg.1', AUT: 'aut.1', BRA: 'bra.1', CHN: 'chn.1', DNK: 'den.1',
  FIN: 'fin.1', IRL: 'irl.1', JPN: 'jpn.1', MEX: 'mex.1', NOR: 'nor.1', RUS: 'rus.1', SWE: 'swe.1',
  USA: 'usa.1', CL: 'uefa.champions',
};
const FRESH_MS = 40 * 1000;
const WINDOW_MS = 7 * 24 * 3600 * 1000; // the engine voids a pick after 7 days without a result
const TIMEOUT_MS = 3500; // tried twice
const PARALLEL = 8;

// ------------------------------------------------------------------ names
const ALIAS = { man: 'manchester', utd: 'united', ath: 'athletic', atl: 'atletico', st: 'saint', nottm: 'nottingham', wolves: 'wolverhampton', qpr: 'queens', spurs: 'tottenham', sp: 'sporting', psg: 'paris', ein: 'eintracht', mgladbach: 'monchengladbach', espanol: 'espanyol', buyuksehyr: 'basaksehir', koln: 'cologne', barca: 'barcelona', sl: 'slovan', hamkam: 'hamarkameratene', coruna: 'deportivo' };
const FILLER = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'cd', 'fk', 'if', 'bk', 'sk', 'ca', 'as', 'the', 'de', 'la', 'club', 'and']);
function words(name) {
  return String(name || '').toLowerCase().replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ß/g, 'ss').replace(/ł/g, 'l').replace(/ı/g, 'i')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
    .map((w) => ALIAS[w] || w).filter((w) => w && !FILLER.has(w));
}
const near = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b.slice(0, 5)) || b.startsWith(a.slice(0, 5))));
function similar(a, b) {
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return 0;
  if (x.join('') === y.join('')) return 1;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  const hits = s.filter((w) => l.some((v) => near(w, v))).length;
  return (hits / s.length) * 0.9 - (l.length - s.length) * 0.02;
}

// ------------------------------------------------------------------ feed
function parse(e) {
  const c = (e.competitions || [])[0] || {};
  const side = (s) => (c.competitors || []).find((t) => t.homeAway === s) || {};
  const h = side('home'), a = side('away');
  const st = (e.status || {}).type || {};
  const names = (t) => [t.displayName, t.shortDisplayName, t.name, t.location].filter(Boolean);
  const goals = (c.details || []).filter((d) => d.scoringPlay && !d.shootout).map((d) => ({
    own: !!d.ownGoal, team: d.team && d.team.id === (h.team || {}).id ? 'home' : 'away',
    player: (((d.athletesInvolved || [])[0]) || {}).displayName || '',
  }));
  return { kickoff: Date.parse(e.date), home: names(h.team || {}), away: names(a.team || {}), hg: Number(h.score), ag: Number(a.score), goals,
    // Extra-time games are left to the engine: bets are settled on 90 minutes.
    state: st.state === 'post' ? (st.completed && st.name === 'STATUS_FULL_TIME' ? 'done' : 'other') : st.state === 'in' ? 'live' : 'pre',
    clock: st.shortDetail || '' };
}

const cache = new Map();
async function scoreboard(league, day) {
  const key = `${league}|${day}`;
  const hit = cache.get(key);
  if (hit && (hit.final || Date.now() - hit.at < FRESH_MS)) return hit.wait;
  const entry = { at: Date.now(), final: false };
  entry.wait = (async () => {
    try {
      const ask = () => fetch(`${API}/${SLUGS[league]}/scoreboard?dates=${day}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const r = await ask().catch(ask);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const games = ((await r.json()).events || []).map(parse);
      // A finished day can't change much; keep it once an hour has passed since the last game ended.
      entry.final = games.length > 0 && games.every((g) => g.state === 'done' && Date.now() - g.kickoff > 3 * 3600 * 1000);
      return games;
    } catch (e) {
      console.error(`Live scores ${key}:`, e.message);
      return hit ? await hit.wait : [];
    }
  })();
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  cache.set(key, entry);
  return entry.wait;
}

// The feed groups games by US Eastern date.
const easternDay = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(iso)).replace(/-/g, '');

function findGame(games, leg) {
  const ko = Date.parse(leg.kickoff);
  const best = (names, n) => Math.max(0, ...names.map((x) => similar(x, n)));
  // Listed kick-off times can be hours out, but no team plays twice in a day.
  const ranked = games.filter((g) => Math.abs(g.kickoff - ko) <= 14 * 3600 * 1000)
    .map((g) => ({ g, h: best(g.home, leg.home), a: best(g.away, leg.away) }))
    .map((r) => ({ ...r, sum: r.h + r.a })).sort((x, y) => y.sum - x.sum);
  const top = ranked[0];
  if (!top || Math.min(top.h, top.a) < 0.4 || top.sum < 1.2) return null;
  if (ranked[1] && top.sum - ranked[1].sum < 0.25) return null; // two games fit: don't guess
  return top.g;
}

// ------------------------------------------------------------------ settling (mirrors outcome() in the engine)
const RESULT = { 1: (h, a) => h > a, X: (h, a) => h === a, 2: (h, a) => h < a, '1X': (h, a) => h >= a, X2: (h, a) => h <= a, 12: (h, a) => h !== a };
function hit(market, h, a) {
  if (RESULT[market]) return RESULT[market](h, a);
  if (market === 'BTTS') return h > 0 && a > 0;
  if (market === 'NG') return !(h > 0 && a > 0);
  if (market === 'H0.5') return h > 0;
  if (market === 'A0.5') return a > 0;
  const line = /^([OU])(\d\.5)$/.exec(market);
  if (line) return line[1] === 'O' ? h + a > Number(line[2]) : h + a < Number(line[2]);
  const combo = /^(1|2|12)([+/])(O\d\.5)$/.exec(market);
  if (combo) {
    const x = hit(combo[1], h, a), y = hit(combo[3], h, a);
    return combo[2] === '+' ? x && y : x || y;
  }
  return null;
}

function scored(leg, g, side) {
  const goals = g.goals.filter((x) => x.team === side);
  if (goals.length !== (side === 'home' ? g.hg : g.ag)) return null; // goal list not complete yet
  const me = words(leg.player);
  let unsure = false;
  for (const x of goals) {
    if (x.own) continue;
    const them = words(x.player);
    if (!them.length) { unsure = true; continue; }
    const shared = me.filter((w) => them.includes(w)).length;
    if (shared && (shared === Math.min(me.length, them.length) || (me[me.length - 1] === them[them.length - 1] && me[0][0] === them[0][0]))) return true;
    if (shared) unsure = true;
  }
  return unsure ? null : false;
}

function settle(leg, g) {
  const m = String(leg.market);
  if (!/^(SC|BB):/.test(m)) return hit(m, g.hg, g.ag);
  const side = leg.side || (leg.team ? (similar(leg.team, leg.home) >= similar(leg.team, leg.away) ? 'home' : 'away') : null);
  if (!side) return null;
  const [us, them] = side === 'home' ? [g.hg, g.ag] : [g.ag, g.hg];
  if (us === 0 || (m.startsWith('BB:') && us <= them)) return false;
  return scored(leg, g, side);
}

// Returns a function that fills in one leg from the live feed (or returns it unchanged).
async function loader(legs, now = Date.now()) {
  const keys = new Map();
  for (const l of legs) {
    const age = now - Date.parse(l.kickoff);
    if (l.result === null && SLUGS[l.league] && age > 0 && age < WINDOW_MS) keys.set(`${l.league}|${easternDay(l.kickoff)}`, null);
  }
  const todo = [...keys.keys()];
  await Promise.all(Array.from({ length: Math.min(PARALLEL, todo.length) }, async () => {
    while (todo.length) { const k = todo.shift(); keys.set(k, await scoreboard(...k.split('|'))); }
  }));
  return (leg) => {
    if (leg.result !== null) return leg;
    const games = keys.get(`${leg.league}|${easternDay(leg.kickoff)}`);
    const g = games && findGame(games, leg);
    if (!g || !Number.isFinite(g.hg) || !Number.isFinite(g.ag)) return leg;
    const score = `${g.hg}-${g.ag}`;
    if (g.state === 'live') return { ...leg, live: { score, clock: g.clock } };
    if (g.state !== 'done') return leg;
    return { ...leg, score, result: settle(leg, g) };
  };
}

function progress(legs) {
  const n = (r) => legs.filter((l) => l.result === r).length;
  const p = { won: n(true), lost: n(false), void: n('void') };
  return { ...p, to_play: legs.length - p.won - p.lost - p.void };
}

// results.json and track.json with everything the live feed already knows filled in.
async function withLive(results, track) {
  const slips = results.slips || [], scorers = track.scorers || [];
  // Slips saved by the engine don't say which team a scorer plays for; the scorer list does.
  const teamOf = new Map(scorers.map((s) => [`${s.kickoff}|${s.market}`, s]));
  const full = (l) => (l.player ? { ...(teamOf.get(`${l.kickoff}|${l.market}`) || {}), ...l } : l);
  try {
    const open = slips.filter((s) => s.result === null);
    const fill = await loader([...open.flatMap((s) => s.legs), ...scorers]);
    const summary = Object.fromEntries(Object.entries(results.summary || {}).map(([k, v]) => [k, { ...v }]));
    const soon = (l) => { const age = Date.now() - Date.parse(l.kickoff); return l.result === null && age > -10 * 60e3 && age < 4 * 3600e3; };
    const next = slips.map((s) => {
      if (s.result !== null) return s;
      const legs = s.legs.map((l) => fill(full(l)));
      let result = null;
      if (legs.some((l) => l.result === false)) result = false;
      else if (legs.every((l) => l.result === true)) result = true;
      else if (legs.every((l) => l.result !== null)) result = 'void';
      if (result === true || result === false) {
        const t = summary[s.name] || { slips: 0, won: 0, expected: 0, profit_per_1000: 0 };
        const n = t.slips + 1, won = t.won + (result ? 1 : 0);
        summary[s.name] = { slips: n, won, hit_rate: won / n, expected: (t.expected * t.slips + s.prob) / n,
          profit_per_1000: Math.round((t.profit_per_1000 * t.slips + (result ? s.odds - 1 : -1) * 1000) / n) };
      }
      return { ...s, legs, result, progress: progress(legs) };
    });
    const doneScorers = scorers.map(fill);
    return { results: { ...results, summary, slips: next }, track: { ...track, scorers: doneScorers },
      poll: next.some((s) => s.legs.some(soon)) || doneScorers.some(soon) };
  } catch (e) {
    console.error('Live results failed:', e);
    return { results, track, poll: false };
  }
}

module.exports = { withLive, loader, settle, hit, similar, findGame, parse, SLUGS };
