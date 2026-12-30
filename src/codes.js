// SportyBet booking codes the owner posts for friends to copy. One live code per slip: a new one
// replaces the old one, and each disappears at its first kick-off, when it can no longer be used.
const picks = require('./picks');
const db = require('./db');

const SLIPS = { rollover: 'Rollover', safest: 'Safest Acca', super: 'Super Acca', odds2: '2 Odds', odds3: '3 Odds',
  win: 'Win combo', scorer: 'Scorer combo', uefa: 'UEFA Acca', long5: 'Long Shot 5', long10: 'Long Shot 10', special: 'Special slip' };
const ALIAS = { '2odds': 'odds2', '3odds': 'odds3', 2: 'odds2', 3: 'odds3', superacca: 'super', safestacca: 'safest', wincombo: 'win', scorercombo: 'scorer', scorers: 'scorer', roll: 'rollover', longshot: 'long5', longshot5: 'long5', longshot10: 'long10' };
const slipKey = (s) => { const k = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return SLIPS[k] ? k : ALIAS[k] || null; };

// Accepts the code itself or a SportyBet share link.
function cleanCode(input) {
  const s = String(input || '').trim();
  const link = /[?&]shareCode=([A-Za-z0-9]+)/i.exec(s);
  const code = (link ? link[1] : s).toUpperCase();
  return /^[A-Z0-9]{4,12}$/.test(code) ? code : null;
}
const shareLink = (code) => `https://www.sportybet.com/ng/?shareCode=${encodeURIComponent(code)}`;

function currentSlip(key) {
  const lg = picks.defaultLeagues();
  const todays = picks.today(lg);
  const made = { rollover: () => picks.rollover(todays).slips[0], safest: () => picks.safestAcca(todays, 5), super: () => picks.superAcca(todays), long5: () => picks.longShot(lg, '5'), long10: () => picks.longShot(lg, '10'),
    odds2: () => picks.targetSlip(todays, '2').slips[0], odds3: () => picks.targetSlip(todays, '3').slips[0], win: () => picks.winCombo(todays).slips[0],
    scorer: () => picks.scorerCombo(todays).slips[0], uefa: () => picks.accaOfDay(picks.upcoming(['CL'], 3), 4) }[key];
  return made ? made() : null;
}

const lagosDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: picks.TZ }).format(new Date(ms));
const lagosTime = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: picks.TZ, weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(d));

// When the code stops being useful: the time given (Lagos), else the slip's first kick-off, else midnight.
function expiry(key, time, now = Date.now()) {
  if (time) {
    const m = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/.exec(String(time).trim());
    if (!m) return { error: 'Write the first kick-off like 20:30.' };
    const at = Date.parse(`${lagosDate(now)}T${m[1].padStart(2, '0')}:${m[2]}:00+01:00`); // Lagos is UTC+1 all year
    return at > now ? { at } : { error: `${m[0]} has already passed today.` };
  }
  const slip = currentSlip(key);
  const first = slip && slip.legs && slip.legs.length ? Math.min(...slip.legs.map((l) => Date.parse(l.kickoff))) : 0;
  return { at: first > now ? first : Date.parse(`${lagosDate(now)}T23:59:00+01:00`) };
}

async function post({ slip, code, time, odds }) {
  if (!db.HAS_DB) return { error: 'Codes need the database: Vercel → Storage → Neon, then redeploy.' };
  const key = slipKey(slip), clean = cleanCode(code);
  if (!clean) return { error: 'That doesn\'t look like a SportyBet code. It should be 4–12 letters and numbers.' };
  if (!key) return { error: `Choose a slip: ${Object.keys(SLIPS).join(', ')}.` };
  const total = odds ? Number(String(odds).replace(',', '.')) : null;
  if (total !== null && !(total > 1 && total < 100000)) return { error: 'Total odds should be a number above 1, like 2.05.' };
  const end = expiry(key, time);
  if (end.error) return end;
  await db.saveCode({ slip: key, code: clean, odds: total, expires: new Date(end.at) });
  seen = null;
  return { ok: true, item: view({ slip: key, code: clean, odds: total, expires: new Date(end.at) }) };
}

async function remove(slip) {
  const key = slipKey(slip);
  if (!key || !db.HAS_DB) return false;
  seen = null;
  return db.deleteCode(key);
}

const view = (r) => ({ slip: r.slip, name: SLIPS[r.slip] || 'Slip', code: r.code, odds: r.odds === null ? null : Number(r.odds), expires: new Date(r.expires),
  until: lagosTime(r.expires), link: shareLink(r.code) });

let seen = null; // short memory so a busy home page doesn't ask the database every time
async function list() {
  if (!db.HAS_DB) return [];
  try {
    if (!seen || Date.now() - seen.at > 15000) seen = { at: Date.now(), rows: await db.liveCodes() };
    const order = Object.keys(SLIPS);
    return seen.rows.map(view).filter((c) => c.expires > new Date()).sort((a, b) => order.indexOf(a.slip) - order.indexOf(b.slip));
  } catch (e) {
    console.error('Codes could not be read:', e.message);
    return [];
  }
}

module.exports = { SLIPS, post, remove, list, cleanCode, slipKey, expiry };
