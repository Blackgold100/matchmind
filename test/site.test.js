// Run with: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert');

process.env.TELEGRAM_BOT_TOKEN = '123:test';
process.env.ADMIN_KEY = 'test-admin-key';
delete process.env.DATABASE_URL;

// Capture calls to the Telegram API instead of sending them.
const sent = [];
let feed = []; // games the fake live-score feed returns
const realFetch = global.fetch;
global.fetch = async (url, opts = {}) => {
  if (String(url).startsWith('https://api.telegram.org/')) {
    const method = String(url).split('/').pop();
    sent.push({ method, body: opts.body ? JSON.parse(opts.body) : {} });
    const result = method === 'getMe' ? { username: 'matchmind_test_bot' } : method === 'getWebhookInfo' ? { url: '' } : true;
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  }
  if (String(url).startsWith('https://site.api.espn.com/')) return { ok: true, status: 200, json: async () => ({ events: feed }) };
  return realFetch(url, opts);
};

const app = require('../server');
const picks = require('../src/picks');
const data = require('../src/data');
const telegram = require('../src/telegram');
let server, base;

before(async () => {
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = (p, headers = {}) => realFetch(base + p, { headers, redirect: 'manual' });

test('every page renders', async () => {
  for (const p of ['/', '/?day=all', '/super-acca', '/safest-acca?legs=3', '/rollover', '/uefa', '/how-it-works', '/value', '/combos', '/results', '/leagues', '/bot', '/accas', '/odds', '/codes', '/long-shot']) {
    const r = await get(p);
    assert.strictEqual(r.status, 200, p);
    const html = await r.text();
    assert.match(html, /MatchMind/, p);
  }
});

test('unknown pages and matches return 404', async () => {
  assert.strictEqual((await get('/nope')).status, 404);
  assert.strictEqual((await get('/match/not-a-match')).status, 404);
});

test('league choice is saved in a cookie and filters pages', async () => {
  const r = await realFetch(base + '/leagues', { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'league=E0&league=XX' });
  assert.strictEqual(r.status, 302);
  const cookie = r.headers.get('set-cookie');
  assert.match(cookie, /mm_leagues=E0;/);
  const html = await (await get('/leagues', { cookie: 'mm_leagues=E0' })).text();
  assert.match(html, /your 1 league|Following 1 league|value="E0" checked/);
});

test('acca maths: combined chance and odds multiply', () => {
  const legs = [{ prob: 0.8, odds: 1.2, odds_real: true }, { prob: 0.5, odds: 2, odds_real: false }];
  const a = picks.combine(legs, 'T');
  assert.strictEqual(a.combined_prob, 0.4);
  assert.strictEqual(a.combined_odds, 2.4);
  assert.strictEqual(a.all_odds_real, false);
});

test('estimated prices are above 1 and real prices are kept', () => {
  const p = { probs: { 'O0.5': 0.96, '1': 0.5 }, odds: { '1': 1.95 } };
  assert.deepStrictEqual(picks.price(p, '1'), { odds: 1.95, real: true });
  const est = picks.price(p, 'O0.5');
  assert.ok(est.odds > 1 && est.odds < 1.1 && !est.real);
});

test('rollover slips use 2-4 legs from different games at 1.30-1.50 odds', () => {
  const mk = (id, prob) => ({ id, league: 'E0', home: 'H' + id, away: 'A' + id, kickoff: new Date().toISOString(), quality: 1,
    xg_home: 1.5, xg_away: 1, odds: {}, probs: { 'O0.5': prob, 'O1.5': prob - 0.1, '1X': 0.85, X2: 0.5, 'H0.5': 0.85, 'A0.5': 0.7, 'U3.5': 0.7, '12': 0.7, '1': 0.6, '2': 0.2 } });
  const r = picks.rollover([mk(1, 0.95), mk(2, 0.94), mk(3, 0.93), mk(4, 0.92), mk(5, 0.9)]);
  assert.ok(r.slips.length > 0);
  for (const s of r.slips) {
    assert.ok(s.size >= 2 && s.size <= 4);
    assert.ok(s.combined_odds >= 1.3 && s.combined_odds <= 1.5, String(s.combined_odds));
    assert.strictEqual(new Set(s.legs.map((l) => l.match_id)).size, s.size);
  }
});

test('2 and 3 odds slips: few games, right range, and real prices never change the choice', () => {
  const mk = (id, base, odds = {}) => ({ id, league: 'E0', home: 'H' + id, away: 'A' + id, kickoff: new Date().toISOString(), quality: 1,
    odds, probs: { '1': base, X: 0.2, '2': 0.1, 'O2.5': base - 0.05, '1+O1.5': base - 0.08, '1+O2.5': base - 0.2, '1/O2.5': base + 0.12, '12/O2.5': 0.85 } });
  const games = (odds) => [mk(1, 0.7, odds), mk(2, 0.66, odds), mk(3, 0.62, odds), mk(4, 0.6, odds)];
  for (const [t, max] of [['2', 2], ['3', 3]]) {
    const r = picks.targetSlip(games(), t);
    assert.ok(r.slips.length > 0, t);
    for (const s of r.slips) {
      const est = s.legs.reduce((a, l) => a * l.est, 1);
      assert.ok(s.size <= max && est >= r.odds_range[0] && est <= r.odds_range[1], `${t}: ${s.size} games at ${est}`);
    }
    const priced = picks.targetSlip(games({ '1': 9, 'O2.5': 1.01 }), t);
    assert.deepStrictEqual(priced.slips.map((s) => s.legs.map((l) => l.match_id + l.market)), r.slips.map((s) => s.legs.map((l) => l.match_id + l.market)));
  }
  assert.match(picks.plain({ market: '12/O2.5' }), /loses only on 0-0 or 1-1/);
});

test('one-day slips stay on one day; long shots use separate days and no team twice', () => {
  const lg = data.leagues().leagues.map((l) => l.code);
  const day = picks.today(lg);
  const legDays = (a) => new Set(a.legs.map((l) => l.local_day)).size;
  for (const a of [picks.safestAcca(day, 5), picks.superAcca(day)]) assert.ok(legDays(a) <= 1, a.name);
  for (const size of ['5', '10']) {
    const a = picks.longShot(lg, size);
    if (!a.legs.length) continue;
    assert.ok(legDays(a) >= 2, 'separate days');
    const teams = a.legs.flatMap((l) => [l.home, l.away]);
    assert.strictEqual(new Set(teams).size, teams.length);
    assert.ok(a.legs.reduce((x, l) => x * l.est, 1) >= Number(size));
    assert.ok(a.legs.every((l) => l.prob >= 0.5));
  }
});

test('win combos use straight wins within the odds range', () => {
  const mk = (id, p1) => ({ id, league: 'E0', home: 'H' + id, away: 'A' + id, kickoff: new Date().toISOString(), quality: 1,
    odds: { '1': Math.round(100 / p1 * 0.95) / 100, X: 4, '2': 6 }, probs: { '1': p1, X: 0.2, '2': 0.1 } });
  const r = picks.winCombo([mk(1, 0.72), mk(2, 0.68), mk(3, 0.65), mk(4, 0.6)]);
  assert.ok(r.slips.length > 0);
  for (const s of r.slips) {
    assert.ok(s.combined_odds >= 2 && s.combined_odds <= 4, String(s.combined_odds));
    assert.ok(s.legs.every((l) => l.market === '1' || l.market === '2'));
  }
});

test('plain-English pick labels', () => {
  assert.strictEqual(picks.plain({ market: 'SC:1', player: 'Erling Haaland', team: 'Man City' }), 'Erling Haaland to score (Man City)');
  assert.strictEqual(picks.plain({ market: '1X', home: 'Arsenal', away: 'Chelsea' }), 'Arsenal win or draw');
  assert.strictEqual(picks.bookie({ market: 'O1.5' }), 'Total goals: Over 1.5');
  assert.ok(picks.flag('England').length > 2 && picks.flag('Norway') === '🇳🇴');
});

test('webhook rejects calls without the secret', async () => {
  const r = await realFetch(base + '/api/telegram', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.strictEqual(r.status, 401);
});

test('bot answers commands through the webhook', async () => {
  for (const cmd of ['/start', '/help', '/today', '/superacca', '/safest 3', '/rollover', '/odds2', '/odds3', '/uefa', '/combos', '/scorers', '/results', '/acca', '/value', '/track', '/commands', '/codes', '/setcode ABC123 odds2', '/longshot', '/delcode odds2', 'hello', '/leagues', '/digest on', '/match arsenal', '/today@matchmind_test_bot']) {
    sent.length = 0;
    const update = { update_id: 1, message: { message_id: 1, text: cmd, chat: { id: 555, type: 'private', first_name: 'Zeeb' } } };
    const r = await realFetch(base + '/api/telegram', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': telegram.webhookSecret() },
      body: JSON.stringify(update) });
    assert.strictEqual(r.status, 200, cmd);
    assert.ok(sent.some((s) => s.method === 'sendMessage' && s.body.chat_id === 555 && s.body.text.length > 10), `no reply to ${cmd}`);
    for (const s of sent) assert.ok(!s.body.text || s.body.text.length <= 4096, 'message too long');
  }
});

test('admin setup page needs the key and connects the webhook', async () => {
  assert.strictEqual((await get('/admin/telegram')).status, 401);
  sent.length = 0;
  const r = await get('/admin/telegram?key=test-admin-key&connect=1');
  assert.strictEqual(r.status, 200);
  const hook = sent.find((s) => s.method === 'setWebhook');
  assert.ok(hook && hook.body.url.endsWith('/api/telegram') && hook.body.secret_token === telegram.webhookSecret());
  assert.ok(sent.find((s) => s.method === 'setMyCommands'));
});

test('digest cron is protected', async () => {
  assert.strictEqual((await get('/api/cron/digest')).status, 401);
  const ok = await get('/api/cron/digest', { 'user-agent': 'vercel-cron/1.0' });
  assert.strictEqual(ok.status, 200);
});

// ------------------------------------------------------------------ live results
const live = require('../src/live');
const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
const game = (home, away, hg, ag, name, details = [], min = 115) => ({ date: ago(min),
  status: { type: { state: name === 'STATUS_FULL_TIME' || name === 'STATUS_FINAL_AET' ? 'post' : 'in', completed: name !== 'STATUS_SECOND_HALF', name, shortDetail: name === 'STATUS_SECOND_HALF' ? "67'" : 'FT' } },
  competitions: [{ competitors: [{ homeAway: 'home', score: String(hg), team: { id: '1', displayName: home } }, { homeAway: 'away', score: String(ag), team: { id: '2', displayName: away } }], details }] });
const goal = (team, player, extra = {}) => ({ scoringPlay: true, team: { id: team }, athletesInvolved: [{ displayName: player }], ...extra });
const pick = (home, away, market, extra = {}) => ({ home, away, market, league: 'E0', kickoff: ago(115), prob: 0.6, odds: 2, result: null, score: null, ...extra });

test('live feed settles finished games, shows games in play and leaves the rest alone', async () => {
  feed = [game('Manchester United', 'Sunderland', 2, 1, 'STATUS_FULL_TIME', [goal('1', 'Bryan Mbeumo'), goal('1', 'Luke O\'Nien', { ownGoal: true }), goal('2', 'Brian Brobbey')]),
    game('Manchester City', 'Fulham', 0, 0, 'STATUS_SECOND_HALF'), game('Leeds United', 'Everton', 3, 2, 'STATUS_FINAL_AET')];
  const slip = (name, legs) => ({ name, day: 'd', odds: 2, prob: 0.5, result: null, legs });
  const res = { summary: { A: { slips: 1, won: 1, hit_rate: 1, expected: 0.5, profit_per_1000: 1000 } }, slips: [
    slip('A', [pick('Man United', 'Sunderland', '1/O2.5')]), slip('B', [pick('Man United', 'Sunderland', 'X2'), pick('Man City', 'Fulham', '1')]),
    slip('C', [pick('Man United', 'Sunderland', '1'), pick('Man City', 'Fulham', '1')]), slip('D', [pick('Leeds', 'Everton', '1')])] };
  const before = JSON.stringify(res);
  const r = await live.withLive(res, { scorers: [pick('Man United', 'Sunderland', 'SC:1', { player: 'Bryan Mbeumo', side: 'home' }),
    pick('Man United', 'Sunderland', 'SC:2', { player: 'Luke O\'Nien', side: 'home' })] });
  assert.deepStrictEqual(r.results.slips.map((s) => s.result), [true, false, null, null]);
  assert.strictEqual(r.results.slips[2].legs[1].live.score, '0-0');
  assert.strictEqual(r.results.slips[2].progress.to_play, 1);
  assert.deepStrictEqual(r.track.scorers.map((s) => s.result), [true, false], 'an own goal is not a goal for the scorer');
  assert.deepStrictEqual([r.results.summary.A.slips, r.results.summary.A.won, r.results.summary.B.profit_per_1000], [2, 2, -1000]);
  assert.strictEqual(r.poll, true);
  assert.strictEqual(JSON.stringify(res), before, 'saved data is never changed');
});

test('live settling agrees with the engine on every market', () => {
  const cases = { '1': [1, 0], '1X': [1, 1], X2: [0, 1], 12: [2, 1], 'O1.5': [1, 1], 'U3.5': [2, 1], BTTS: [1, 1], NG: [3, 0], 'H0.5': [1, 0], 'A0.5': [0, 1], '1+O2.5': [2, 1], '12/O2.5': [1, 0] };
  for (const [m, [h, a]] of Object.entries(cases)) assert.strictEqual(live.hit(m, h, a), true, m);
  assert.strictEqual(live.hit('12/O2.5', 1, 1), false);
  assert.strictEqual(live.hit('1+O2.5', 1, 0), false);
  assert.strictEqual(live.hit('unknown', 1, 0), null);
});
