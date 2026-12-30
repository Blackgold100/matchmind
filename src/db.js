// League choices and morning-digest settings for each Telegram chat.
// Uses Postgres when DATABASE_URL is set (Vercel → Storage → Neon, as on the book site).
// Without a database the bot still works, but every chat uses the default leagues and
// the morning digest is off, because nothing can be remembered between requests.
const picks = require('./picks');

if (!process.env.DATABASE_URL && process.env.POSTGRES_URL) process.env.DATABASE_URL = process.env.POSTGRES_URL;
const HAS_DB = !!process.env.DATABASE_URL;
let pool = null;
let ready = null;

function getPool() {
  if (!pool) {
    const { Pool } = require('pg');
    const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
    pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: local ? false : { rejectUnauthorized: false },
      max: process.env.VERCEL ? 3 : 10, idleTimeoutMillis: 10000 });
  }
  return pool;
}

async function init() {
  if (!HAS_DB) return;
  if (!ready) {
    ready = getPool().query(`CREATE TABLE IF NOT EXISTS chats (
      chat_id BIGINT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'private',
      name TEXT,
      leagues TEXT NOT NULL,
      digest BOOLEAN NOT NULL DEFAULT TRUE,
      created TIMESTAMPTZ NOT NULL DEFAULT now())`)
      .then(() => getPool().query(`CREATE TABLE IF NOT EXISTS codes (
      slip TEXT PRIMARY KEY, code TEXT NOT NULL, odds NUMERIC, expires TIMESTAMPTZ NOT NULL,
      posted TIMESTAMPTZ NOT NULL DEFAULT now())`))
      .then(() => getPool().query('CREATE TABLE IF NOT EXISTS admins (user_id BIGINT PRIMARY KEY)')).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

async function ensureChat(chatId, kind = 'private', name = '') {
  if (!HAS_DB) return;
  await init();
  await getPool().query('INSERT INTO chats (chat_id, kind, name, leagues) VALUES ($1,$2,$3,$4) ON CONFLICT (chat_id) DO NOTHING',
    [chatId, kind, name, picks.defaultLeagues().join(',')]);
}

async function getLeagues(chatId) {
  if (!HAS_DB) return picks.defaultLeagues();
  await init();
  const { rows } = await getPool().query('SELECT leagues FROM chats WHERE chat_id=$1', [chatId]);
  if (!rows.length) return picks.defaultLeagues();
  return picks.validLeagues(rows[0].leagues.split(',').filter(Boolean));
}

async function setLeagues(chatId, codes) {
  if (!HAS_DB) return;
  await ensureChat(chatId);
  await getPool().query('UPDATE chats SET leagues=$1 WHERE chat_id=$2', [picks.validLeagues(codes).join(','), chatId]);
}

async function toggleLeague(chatId, code) {
  const current = await getLeagues(chatId);
  const next = current.includes(code) ? current.filter((c) => c !== code) : [...current, code];
  await setLeagues(chatId, next);
  return next;
}

async function setDigest(chatId, on) {
  if (!HAS_DB) return;
  await ensureChat(chatId);
  await getPool().query('UPDATE chats SET digest=$1 WHERE chat_id=$2', [on, chatId]);
}

async function digestChats() {
  if (!HAS_DB) return [];
  await init();
  const { rows } = await getPool().query('SELECT chat_id, leagues FROM chats WHERE digest=TRUE');
  return rows.map((r) => ({ chat_id: Number(r.chat_id), leagues: picks.validLeagues(r.leagues.split(',').filter(Boolean)) }));
}

async function chatCount() {
  if (!HAS_DB) return null;
  await init();
  const { rows } = await getPool().query('SELECT COUNT(*)::int AS n FROM chats');
  return rows[0].n;
}

// SportyBet codes and the Telegram accounts allowed to post them (see src/codes.js).
async function saveCode({ slip, code, odds, expires }) {
  await init();
  await getPool().query(`INSERT INTO codes (slip, code, odds, expires) VALUES ($1,$2,$3,$4)
    ON CONFLICT (slip) DO UPDATE SET code=EXCLUDED.code, odds=EXCLUDED.odds, expires=EXCLUDED.expires, posted=now()`, [slip, code, odds, expires]);
}

async function deleteCode(slip) {
  await init();
  return (await getPool().query('DELETE FROM codes WHERE slip=$1 RETURNING slip', [slip])).rows.length > 0;
}

async function liveCodes() {
  await init();
  return (await getPool().query('SELECT slip, code, odds, expires FROM codes WHERE expires > now()')).rows;
}

async function addAdmin(userId) {
  await init();
  await getPool().query('INSERT INTO admins (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
}

async function isAdmin(userId) {
  if (!HAS_DB || !userId) return false;
  await init();
  return (await getPool().query('SELECT 1 FROM admins WHERE user_id=$1', [userId])).rows.length > 0;
}

module.exports = { saveCode, deleteCode, liveCodes, addAdmin, isAdmin, HAS_DB, ensureChat, getLeagues, setLeagues, toggleLeague, setDigest, digestChats, chatCount };
