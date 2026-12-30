// MatchMind website + Telegram bot webhook. Runs on Vercel as an Express app (like the book site)
// or anywhere with `npm start`. Predictions come from /data, written by the Python engine.
process.on('unhandledRejection', (e) => console.error('Unhandled promise rejection:', e));
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const data = require('./src/data');
const picks = require('./src/picks');
const telegram = require('./src/telegram');
const { withLive } = require('./src/live');
const codes = require('./src/codes');
const db = require('./src/db');
const { icon } = require('./src/icons');
const nav = require('./src/nav');
require('./src/views-manifest'); // makes Vercel bundle the templates

const app = express();
const PROD = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'],
      scriptSrc: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"], upgradeInsecureRequests: PROD ? [] : null,
    },
  },
}));
// Vercel's CDN serves public/** directly; this covers local runs.
app.use('/static', express.static(path.join(__dirname, 'public', 'static'), { maxAge: PROD ? '1d' : 0 }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));

// ------------------------------------------------------------------ helpers
const COOKIE = 'mm_leagues';
function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  const m = raw.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
}
function userLeagues(req) {
  const c = readCookie(req, COOKIE);
  if (c === null) return picks.defaultLeagues();
  return picks.validLeagues(c.split(',').filter(Boolean));
}
// The address Telegram should call. Vercel's per-deployment addresses sit behind Vercel's
// login (Deployment Protection), so prefer the project's public production address.
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return `${req.protocol}://${req.get('host')}`.replace(/\/$/, '');
}

app.use((req, res, next) => {
  res.locals.path = req.path;
  res.locals.meta = data.meta();
  res.locals.pct = (p) => `${Math.round(p * 100)}%`;
  res.locals.odds = (l) => `${Number(l.odds).toFixed(2)}${l.odds_real ? '' : '*'}`;
  res.locals.league = picks.leagueInfo;
  res.locals.plain = picks.plain;
  res.locals.bookie = picks.bookie;
  res.locals.inTen = picks.inTen;
  res.locals.flag = picks.flag;
  res.locals.icon = icon;
  res.locals.slipText = picks.slipText;
  res.locals.slipData = picks.slipData;
  res.locals.NAV = nav.NAV;
  res.locals.TABS = nav.TABS;
  res.locals.isActive = nav.activeFor(req.path);
  res.locals.botUsername = process.env.TELEGRAM_BOT_USERNAME || '';
  res.locals.updated = (() => {
    const u = data.meta().updated_at;
    if (!u) return '';
    return new Intl.DateTimeFormat('en-GB', { timeZone: picks.TZ, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(u));
  })();
  req.leagues = userLeagues(req);
  res.locals.myLeagues = req.leagues;
  next();
});

// ------------------------------------------------------------------ pages
app.get('/', async (req, res) => {
  const all = picks.upcoming(req.leagues, 10);
  const days = [...new Map(all.map((p) => [p.local_date, p.local_day])).entries()];
  const day = days.find(([d]) => d === req.query.day) ? req.query.day : (picks.today(req.leagues)[0] || {}).local_date;
  let preds = req.query.day === 'all' ? all : all.filter((p) => p.local_date === day);
  if (req.query.value === '1') preds = preds.filter((p) => (p.value || []).length);
  const groups = [];
  for (const code of req.leagues) {
    const games = preds.filter((p) => p.league === code);
    if (games.length) groups.push({ league: picks.leagueInfo(code), games });
  }
  const todays = picks.today(req.leagues);
  const pickOfDay = todays.filter((p) => p.best_pick && p.quality >= 0.4).map((p) => p.best_pick).sort((a, b) => b.prob - a.prob)[0] || null;
  const quick = {
    pickOfDay,
    safest: picks.safestAcca(todays, 3),
    rollover: (picks.rollover(todays).slips || [])[0] || null,
    superAcca: picks.superAcca(todays),
    longShot: picks.longShot(req.leagues, '5'),
    games: todays.length,
    valueCount: picks.valueBets(todays).length,
  };
  res.render('fixtures', { title: 'Today', days, day: req.query.day === 'all' ? 'all' : day, groups, valueOnly: req.query.value === '1', total: preds.length, quick, codes: await codes.list() });
});

app.get('/match/:id', (req, res) => {
  const p = data.predictions().find((x) => x.id === req.params.id);
  if (!p) return res.status(404).render('error', { title: 'Not found', message: 'That match is no longer in the upcoming list.' });
  res.render('match', { title: `${p.home} v ${p.away}`, p });
});

app.get('/accas', async (req, res) => {
  const todays = picks.today(req.leagues);
  const uefa = picks.accaOfDay(picks.upcoming(['CL'], 3), 4);
  const tiles = [
    { href: '/super-acca', icon: 'trophy', name: 'Super Acca', tone: 'gold', blurb: 'Best pick from each league', acca: picks.superAcca(todays) },
    { href: '/safest-acca', icon: 'shield', name: 'Safest Acca', tone: 'green', blurb: 'The 5 most likely picks', acca: picks.safestAcca(todays, 5) },
    { href: '/rollover', icon: 'rollover', name: 'Rollover', tone: 'blue', blurb: 'Safest 2–4 games at 1.30–1.50', acca: (picks.rollover(todays).slips || [])[0] },
    { href: '/odds', icon: 'ticket', name: '2 Odds', tone: 'green', blurb: 'About 2 odds from 1–2 games', acca: picks.targetSlip(todays, '2').slips[0] },
    { href: '/odds', icon: 'ticket', name: '3 Odds', tone: 'orange', blurb: 'About 3 odds from 1–3 games', acca: picks.targetSlip(todays, '3').slips[0] },
    { href: '/combos', icon: 'bolt', name: 'Win combo', tone: 'red', blurb: 'Straight wins at 2.00–4.00', acca: (picks.winCombo(todays).slips || [])[0] },
    { href: '/combos', icon: 'fire', name: 'Scorer combo', tone: 'orange', blurb: 'Anytime scorers at 2.50–6.00', acca: (picks.scorerCombo(todays).slips || [])[0] },
  ];
  const several = [
    { href: '/long-shot', icon: 'rocket', name: 'Long Shot 5', tone: 'gold', blurb: 'About 5 odds, strongest pick of each day', acca: picks.longShot(req.leagues, '5') },
    { href: '/long-shot', icon: 'rocket', name: 'Long Shot 10', tone: 'red', blurb: 'About 10 odds, for a small stake', acca: picks.longShot(req.leagues, '10') },
    { href: '/uefa', icon: 'europe', name: 'UEFA Acca', tone: 'purple', blurb: 'Champions League, 4 games', acca: uefa },
  ];
  res.render('accas', { title: 'All slips', day: (todays[0] || {}).local_day || '', groups: [tiles, several], codes: await codes.list() });
});

app.get('/super-acca', (req, res) => {
  res.render('super', { title: 'Super Acca', acca: picks.superAcca(picks.today(req.leagues)) });
});

app.get('/long-shot', (req, res) => {
  const bt = Object.fromEntries((data.backtest().picks || []).map((r) => [r.key, r]));
  res.render('longshot', { title: 'Long shots', days: picks.longShotDays(), shots: ['5', '10'].map((k) => ({ odds: k, acca: picks.longShot(req.leagues, k), test: bt[`long${k}`] })) });
});

app.get('/safest-acca', (req, res) => {
  const legs = Math.max(2, Math.min(8, parseInt(req.query.legs, 10) || 5));
  res.render('safest', { title: 'Safest Acca', acca: picks.safestAcca(picks.today(req.leagues), legs), legs });
});

app.get('/rollover', (req, res) => {
  res.render('rollover', { title: 'Rollover', r: picks.rollover(picks.today(req.leagues)) });
});

app.get('/odds', (req, res) => {
  const todays = picks.today(req.leagues);
  const bt = Object.fromEntries((data.backtest().picks || []).map((r) => [r.key, r]));
  res.render('targets', { title: '2 & 3 Odds', day: (todays[0] || {}).local_day || '',
    targets: ['2', '3'].map((t) => ({ ...picks.targetSlip(todays, t), test: bt[`odds${t}`] })) });
});

app.get('/uefa', (req, res) => {
  const games = picks.upcoming(['CL'], 10);
  const days = [];
  for (const p of games) {
    let d = days.find((x) => x.date === p.local_date);
    if (!d) { d = { date: p.local_date, day: p.local_day, games: [] }; days.push(d); }
    d.games.push(p);
  }
  const acca = picks.accaOfDay(picks.upcoming(['CL'], 3), 4);
  acca.name = 'UEFA Acca';
  res.render('uefa', { title: 'UEFA Picks', games, days, acca });
});

app.get('/how-it-works', (req, res) => res.render('guide', { title: 'How it works' }));

app.get('/value', (req, res) => {
  res.render('value', { title: 'Value', bets: picks.valueBets(picks.upcoming(req.leagues, 4)) });
});

app.get('/combos', (req, res) => {
  const todays = picks.today(req.leagues);
  const soon = picks.upcoming(req.leagues, 3);
  res.render('combos', { title: 'Combos & scorers', win: picks.winCombo(todays), scorer: picks.scorerCombo(todays),
    builders: picks.topBuilders(soon), scorers: picks.topScorers(soon), day: (todays[0] || {}).local_day || '' });
});

app.get('/results', async (req, res) => {
  const now = await withLive(data.results(), data.track());
  res.render('results', { title: 'Results', ...now, bt: data.backtest() });
});
app.get('/track-record', (req, res) => res.redirect(301, '/results'));

app.get('/leagues', (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  const list = data.leagues().leagues.filter((l) => !q || `${l.name} ${l.country}`.toLowerCase().includes(q));
  res.render('leagues', { title: 'My leagues', list, q: req.query.q || '', saved: req.query.saved === '1' });
});

app.post('/leagues', (req, res) => {
  let codes = req.body.league || [];
  if (!Array.isArray(codes)) codes = [codes];
  if (req.body.reset) codes = picks.defaultLeagues();
  const value = picks.validLeagues(codes).join(',');
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax${PROD ? '; Secure' : ''}`);
  res.redirect('/leagues?saved=1');
});

app.get('/codes', async (req, res) => res.render('codes', { title: 'SportyBet codes', codes: await codes.list() }));

app.get('/bot', (req, res) => res.render('bot', { title: 'Telegram bot' }));

// ------------------------------------------------------------------ JSON (for other tools)
app.get('/api/predictions', (req, res) => {
  const leagues = req.query.leagues ? picks.validLeagues(String(req.query.leagues).split(',')) : req.leagues;
  res.json(picks.upcoming(leagues, 10));
});

// ------------------------------------------------------------------ Telegram
app.post('/api/telegram', express.json({ limit: '1mb' }), async (req, res) => {
  if (!process.env.TELEGRAM_BOT_TOKEN) return res.status(503).send('Bot not configured');
  if (req.get('X-Telegram-Bot-Api-Secret-Token') !== telegram.webhookSecret()) return res.status(401).send('Bad secret');
  try { await telegram.handleUpdate(req.body); } catch (e) { console.error('Telegram update failed:', e); }
  res.send('ok'); // always 200, or Telegram retries the same update
});

// One-time setup: open /admin/telegram?key=YOUR_ADMIN_KEY after deploying.
app.get('/admin/telegram', async (req, res) => {
  const key = process.env.ADMIN_KEY;
  if (!key || req.query.key !== key) return res.status(401).render('error', { title: 'Not allowed', message: 'Add ADMIN_KEY in your Vercel settings, then open this page with ?key=YOUR_ADMIN_KEY.' });
  const checks = {
    token: !!process.env.TELEGRAM_BOT_TOKEN, db: db.HAS_DB, publicUrl: baseUrl(req),
    data: data.predictions().length, updated: res.locals.updated,
  };
  // Can the outside world reach the webhook, or does Vercel's login page get in the way?
  try {
    const r = await fetch(`${checks.publicUrl}/api/telegram`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const text = await r.text();
    checks.reachable = text === 'Bad secret' || text === 'Bot not configured';
  } catch (e) { checks.reachable = null; }
  let result = null;
  if (checks.token && req.query.connect === '1') result = await telegram.setup(baseUrl(req));
  else if (checks.token) result = { info: await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getWebhookInfo`).then((r) => r.json()).catch(() => null) };
  const chats = await db.chatCount().catch(() => null);
  res.render('admin-telegram', { title: 'Bot setup', checks, result, chats, key });
});

// Post or remove a SportyBet code: /admin/codes?key=YOUR_ADMIN_KEY
async function codesPage(req, res, key, message = null) {
  if (!process.env.ADMIN_KEY || key !== process.env.ADMIN_KEY) return res.status(401).render('error', { title: 'Not allowed', message: 'Open this page with ?key=YOUR_ADMIN_KEY.' });
  res.set('Cache-Control', 'no-store');
  res.render('admin-codes', { title: 'Post a code', key, message, slips: codes.SLIPS, codes: await codes.list(), hasDb: db.HAS_DB });
}
app.get('/admin/codes', (req, res) => codesPage(req, res, req.query.key));
app.post('/admin/codes', async (req, res) => {
  const b = req.body || {};
  if (!process.env.ADMIN_KEY || b.key !== process.env.ADMIN_KEY) return codesPage(req, res, null);
  if (b.remove) return codesPage(req, res, b.key, (await codes.remove(b.remove)) ? { ok: true, text: 'Code removed.' } : { ok: false, text: 'That code was already gone.' });
  const r = await codes.post(b);
  return codesPage(req, res, b.key, r.ok ? { ok: true, text: `Posted: ${r.item.name} ${r.item.code}, shown until ${r.item.until}.` } : { ok: false, text: r.error });
});

// Morning digest: Vercel Cron calls this once a day (see vercel.json).
app.get('/api/cron/digest', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const ok = secret ? req.get('authorization') === `Bearer ${secret}` : /vercel-cron/.test(req.get('user-agent') || '');
  if (!ok) return res.status(401).send('Unauthorized');
  if (!process.env.TELEGRAM_BOT_TOKEN) return res.json({ sent: 0, reason: 'no token' });
  res.json({ sent: await telegram.sendDigest() });
});

app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'That page does not exist.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Error', message: 'Something went wrong. Try again in a moment.' });
});

module.exports = app;

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, '0.0.0.0', () => console.log(`MatchMind running on http://localhost:${PORT}`));
}
