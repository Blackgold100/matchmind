// Telegram bot, run as a webhook inside the website (no separate server needed).
// Telegram sends each message to POST /api/telegram; we reply through the Bot API.
const crypto = require('crypto');
const picks = require('./picks');
const db = require('./db');
const data = require('./data');
const { withLive } = require('./live');
const codes = require('./codes');

const TOKEN = () => process.env.TELEGRAM_BOT_TOKEN || '';
const CONF = { strong: '🟢', moderate: '🟡', risky: '🔴' };
const MAX = 3900;
const FOOT = '\n<i>* estimated price (the free feed only carries 1X2 and Over/Under 2.5 odds). Probabilities, not promises.</i>';

// Secret Telegram sends back with every webhook call, so strangers can't post fake updates.
function webhookSecret() {
  if (process.env.TELEGRAM_WEBHOOK_SECRET) return process.env.TELEGRAM_WEBHOOK_SECRET;
  return crypto.createHash('sha256').update('matchmind:' + TOKEN()).digest('hex').slice(0, 48);
}

async function api(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN()}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
  if (!j.ok) console.error(`Telegram ${method} failed:`, j.description);
  return j;
}

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const pct = (p) => `${Math.round(p * 100)}%`;
const odds = (l) => `${Number(l.odds).toFixed(2)}${l.odds_real ? '' : '*'}`;
const flag = (code) => picks.leagueInfo(code).flag;

function chunks(text) {
  const out = [];
  let cur = '';
  for (const line of text.split('\n')) {
    if (cur.length + line.length + 1 > MAX) { out.push(cur); cur = ''; }
    cur += line + '\n';
  }
  if (cur.trim()) out.push(cur);
  return out;
}

async function send(chatId, text, extra = {}) {
  for (const part of chunks(text)) {
    await api('sendMessage', { chat_id: chatId, text: part, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
  }
}

// ------------------------------------------------------------------ formatting
function fmtLeg(l, showConf = false) {
  const conf = showConf && l.confidence ? ` ${CONF[l.confidence]}` : '';
  return `${esc(l.home)} v ${esc(l.away)}${l.when ? ` (${l.when})` : ''}\n   ➜ <b>${esc(picks.plain(l))}</b> · ${pct(l.prob)}${conf}\n   <i>Bet: ${esc(picks.bookie(l))} @${odds(l)}</i>`;
}

function fmtAcca(a) {
  if (!a.legs.length) return `<b>${a.name}</b>\nNo qualifying legs right now. ${esc(a.note || '')}`;
  const lines = [`<b>🎯 ${a.name}</b> (${a.size} legs)`];
  a.legs.forEach((l, i) => lines.push(`${i + 1}. ${flag(l.league)} ${fmtLeg(l)}`));
  lines.push(`\n<b>Total odds:</b> ${a.combined_odds.toFixed(2)}${a.all_odds_real ? '' : '*'} (₦1,000 returns ₦${Math.round(a.combined_odds * 1000).toLocaleString()})`);
  lines.push(`<b>Chance every game lands:</b> ${pct(a.combined_prob)} (${picks.inTen(a.combined_prob)})`);
  if (a.value) lines.push('✅ Pays more than the model\'s chance implies (value).');
  if (a.note) lines.push(`<i>${esc(a.note)}</i>`);
  lines.push(`\n🍀 <b><i>${picks.LUCK}</i></b> 🍀`);
  return lines.join('\n');
}

function fmtMatch(p) {
  const pr = p.probs;
  const lg = picks.leagueInfo(p.league);
  const lines = [
    `<b>${picks.flag(p.home_country)} ${esc(p.home)} v ${esc(p.away)} ${picks.flag(p.away_country)}</b>`,
    `${lg.flag} ${esc(lg.name)}${p.stage ? ' · ' + esc(p.stage) : ''} · ${p.local_day}, ${p.local_time}`, '',
    `<b>1X2:</b> ${pct(pr['1'])} / ${pct(pr.X)} / ${pct(pr['2'])}`,
  ];
  if (p.odds['1']) lines.push(`<b>Odds:</b> ${p.odds['1'].toFixed(2)} / ${p.odds.X.toFixed(2)} / ${p.odds['2'].toFixed(2)}`);
  lines.push(
    `<b>Double chance:</b> 1X ${pct(pr['1X'])} · X2 ${pct(pr.X2)} · 12 ${pct(pr['12'])}`,
    `<b>Goals:</b> O1.5 ${pct(pr['O1.5'])} · O2.5 ${pct(pr['O2.5'])} · U3.5 ${pct(pr['U3.5'])}`,
    `<b>At least 1 goal:</b> ${pct(pr['O0.5'])} · <b>GG:</b> ${pct(pr.BTTS)}`,
    `<b>Expected goals:</b> ${p.xg_home.toFixed(1)} – ${p.xg_away.toFixed(1)}`,
    `<b>Likely scores:</b> ${p.top_scores.map(([s, q]) => `${s} (${pct(q)})`).join(', ')}`,
    `<b>Form:</b> ${esc(p.home)} ${p.form_home || '–'} · ${esc(p.away)} ${p.form_away || '–'}`,
    `<b>Data:</b> ${p.quality_label}`,
  );
  if (p.best_pick) {
    const b = p.best_pick;
    lines.push('', `⭐ <b>Our pick: ${esc(picks.plain(b))}</b>`, `${pct(b.prob)} (${picks.inTen(b.prob)}) ${CONF[b.confidence]} ${b.confidence}`, `<i>Bet: ${esc(picks.bookie(b))} @${odds(b)}</i>`);
  }
  if ((p.scorers || []).length) lines.push('', '<b>Likely scorers:</b> ' + p.scorers.slice(0, 4).map((l) => `${esc(l.player)} ${pct(l.prob)}`).join(', '));
  if ((p.h2h || []).length) lines.push(`<b>Last meetings:</b> ${p.h2h.slice(0, 4).map((g) => `${esc(g.home)} ${g.score} ${esc(g.away)}`).join(' · ')}`);
  if ((p.insights || []).length) lines.push('', '<b>Why, and what could go wrong</b>', ...p.insights.map((i) => `${{ record: '📊', run: '📈', shots: '🎯', pick: '✅', warn: '⚠️' }[i.kind] || '•'} ${esc(i.text)}`));
  for (const v of p.value || []) lines.push(`💰 <b>Value:</b> ${esc(v.label)} @${v.odds.toFixed(2)} (model ${pct(v.prob)}, edge +${Math.round(v.edge * 100)}%)`);
  if (process.env.PUBLIC_URL) lines.push(`\n<a href="${process.env.PUBLIC_URL}/match/${encodeURIComponent(p.id)}">Open on the website</a>`);
  return lines.join('\n') + FOOT;
}

const NO_GAMES = 'No upcoming fixtures in your leagues yet. The free feed adds weekend games on Friday and midweek games on Tuesday. Use /leagues to add more leagues.';

const HELP = `<b>MatchMind</b> — football predictions for you and your friends.

<b>Daily picks</b>
/today – today's games and the best pick for each
/match <i>team team</i> – full breakdown of one game (e.g. /match arsenal chelsea)
/acca – the 4 strongest picks as one slip

<b>One day only</b>
/superacca – best pick from each of your leagues
/safest – the 5 most likely picks (/safest 3 for three)
/rollover – safest 2–4 game slip at 1.30–1.50 odds
/odds2 – about 2 odds from 1–2 games
/odds3 – about 3 odds from 1–3 games
/combos – win combo, goalscorer combo and bet builders
/scorers – most likely goalscorers
/codes – SportyBet codes to copy

<b>Several days</b>
/longshot – games on separate days, about 5 and 10 odds
/uefa – Champions League picks

<b>Results</b>
/results – how our slips did
/track – how single picks did

<b>Settings</b>
/leagues – choose this chat's leagues
/digest on | /digest off – morning picks around 09:00
/help – this list

Probabilities, not promises. Bet only what you can afford to lose.`;

async function sendTarget(ctx, target) {
  const r = picks.targetSlip(picks.today(ctx.leagues), target);
  if (!r.slips.length) return send(ctx.chatId, `No slip fits ${r.name} in your leagues today. Try /safest or add leagues with /leagues.`);
  let text = fmtAcca({ ...r.slips[0], name: r.name });
  for (const s of r.slips.slice(1)) text += `\n\n<b>Backup ${s.name.slice(-1)}:</b> ` + s.legs.map((l) => `${esc(l.home)} v ${esc(l.away)} (${esc(picks.plain(l))})`).join('; ') + ` · odds ${s.combined_odds.toFixed(2)}${s.all_odds_real ? '' : '*'} · ${pct(s.combined_prob)}`;
  const t = (data.backtest().picks || []).find((x) => x.key === `odds${target}`);
  if (t) text += `\n\n<i>On past games ${t.won} of ${t.n} of these slips landed (${pct(t.hit)}). Keep stakes small.</i>`;
  text += '\n<i>Chosen on our estimated prices, so the real total can be lower or higher. If your bookmaker pays clearly less, skip it.</i>';
  return send(ctx.chatId, text + FOOT);
}

// ------------------------------------------------------------------ commands
const commands = {
  async start(ctx) {
    const names = ctx.leagues.map((c) => picks.leagueInfo(c).name).join(', ');
    let text = `${HELP}\n\n<b>This chat's leagues:</b> ${esc(names)}`;
    if (!db.HAS_DB) text += '\n<i>(League choices and the morning digest need the database: see the README.)</i>';
    await send(ctx.chatId, text);
  },
  async help(ctx) { await send(ctx.chatId, HELP); },

  async today(ctx) {
    const preds = picks.today(ctx.leagues);
    if (!preds.length) return send(ctx.chatId, NO_GAMES);
    const lines = [`<b>📅 Picks for ${preds[0].local_day}</b>`];
    for (const code of ctx.leagues) {
      const games = preds.filter((p) => p.league === code);
      if (!games.length) continue;
      const lg = picks.leagueInfo(code);
      lines.push(`\n${lg.flag} <b>${esc(lg.name)}</b>`);
      for (const p of games) {
        const b = p.best_pick;
        const pick = b ? `<b>${esc(picks.plain(b))}</b> ${pct(b.prob)} ${CONF[b.confidence]} <i>(${esc(b.short)} @${odds(b)})</i>` : 'no pick';
        lines.push(`${p.local_time} ${esc(p.home)} v ${esc(p.away)}\n   ➜ ${pick}${(p.value || []).length ? ' 💰' : ''}`);
      }
    }
    lines.push('\n🟢 strong 🟡 moderate 🔴 risky · 💰 value · /match for detail');
    await send(ctx.chatId, lines.join('\n') + FOOT);
  },

  async match(ctx) {
    if (!ctx.args) return send(ctx.chatId, 'Usage: /match arsenal chelsea');
    const p = picks.findMatch(ctx.args);
    if (!p) return send(ctx.chatId, `No upcoming match found for “${esc(ctx.args)}”.`);
    await send(ctx.chatId, fmtMatch(p));
  },

  async superacca(ctx) {
    const acca = picks.superAcca(picks.today(ctx.leagues));
    let text = fmtAcca(acca);
    for (const s of acca.split) text += `\n\n<b>${s.name}</b>: ${s.size} legs · odds ${s.combined_odds.toFixed(2)} · chance ${pct(s.combined_prob)}`;
    if (acca.split.length) text += '\n<i>Two smaller accas: one losing leg no longer sinks everything.</i>';
    await send(ctx.chatId, text + FOOT);
  },

  async safest(ctx) {
    const n = Math.max(2, Math.min(10, parseInt(ctx.args, 10) || 5));
    await send(ctx.chatId, fmtAcca(picks.safestAcca(picks.today(ctx.leagues), n)) + FOOT);
  },

  async rollover(ctx) {
    const r = picks.rollover(picks.today(ctx.leagues));
    const [lo, hi] = r.odds_range;
    if (!r.slips.length) return send(ctx.chatId, `No combination of safe picks reaches ${lo.toFixed(2)}–${hi.toFixed(2)} odds today.`);
    let text = `<b>🔁 Rollover</b>: safest ${r.legs_range[0]}–${r.legs_range[1]} game slip at ${lo.toFixed(2)}–${hi.toFixed(2)} odds\n\n` + fmtAcca(r.slips[0]);
    for (const s of r.slips.slice(1)) text += `\n\n<b>Backup ${s.name.slice(-1)}:</b> ` + s.legs.map((l) => `${esc(l.home)} v ${esc(l.away)} (${esc(picks.plain(l))})`).join('; ') + ` · odds ${s.combined_odds.toFixed(2)}* · ${pct(s.combined_prob)}`;
    text += `\n\n<b>Rollover maths:</b> at ${pct(r.slips[0].combined_prob)} a day, the chance of no loss for 7 days is ${pct(r.survival[7])}. One loss ends the roll, so take some winnings out along the way.`;
    await send(ctx.chatId, text + FOOT);
  },

  async odds2(ctx) { await sendTarget(ctx, '2'); },
  async odds3(ctx) { await sendTarget(ctx, '3'); },

  async longshot(ctx) {
    const shots = ['5', '10'].map((k) => [k, picks.longShot(ctx.leagues, k)]).filter(([, a]) => a.legs.length);
    if (!shots.length) return send(ctx.chatId, 'Not enough games on separate days yet. Try again when more games are listed, or add leagues with /leagues.');
    const bt = Object.fromEntries((data.backtest().picks || []).map((r) => [r.key, r]));
    const parts = shots.map(([k, a]) => {
      const t = bt[`long${k}`];
      return fmtAcca({ ...a, legs: a.legs.map((l) => ({ ...l, when: `${l.local_day} ${l.local_time}` })) }) + (t ? `\n<i>On past games ${t.won} of ${t.n} landed (${pct(t.hit)}).</i>` : '');
    });
    await send(ctx.chatId, '<b>🚀 Long shots</b>: games on separate days. Most of these lose, so keep the stake small.\n\n' + parts.join('\n\n') + FOOT);
  },

  async uefa(ctx) {
    const games = picks.upcoming(['CL'], 10);
    if (!games.length) return send(ctx.chatId, 'No Champions League games in the next 10 days.');
    const lines = ['<b>🇪🇺 UEFA Picks: Champions League</b>'];
    let day = '';
    for (const p of games.slice(0, 24)) {
      if (p.local_day !== day) { day = p.local_day; lines.push(`\n<b>${day}</b>`); }
      const b = p.best_pick;
      lines.push(`${p.local_time} ${picks.flag(p.home_country)} ${esc(p.home)} v ${esc(p.away)} ${picks.flag(p.away_country)}` +
        (b ? `\n   ➜ <b>${esc(picks.plain(b))}</b> ${pct(b.prob)} ${CONF[b.confidence]}${p.quality_label === 'limited' ? ' ⚠️ limited data' : ''}` : ''));
    }
    const acca = picks.accaOfDay(picks.upcoming(['CL'], 3), 4);
    acca.name = 'UEFA Acca';
    await send(ctx.chatId, lines.join('\n') + '\n\n' + fmtAcca(acca) + FOOT);
  },

  async combos(ctx) {
    const todays = picks.today(ctx.leagues);
    const w = picks.winCombo(todays);
    const sc = picks.scorerCombo(todays);
    let text = `<b>🏆 Win combo</b> (straight wins, odds ${w.odds_range[0].toFixed(2)}–${w.odds_range[1].toFixed(2)})\n`;
    text += w.slips.length ? fmtAcca(w.slips[0]) : 'No winner combination fits today.';
    text += `\n\n<b>⚽ Goalscorer combo</b> (odds ${sc.odds_range[0].toFixed(2)}–${sc.odds_range[1].toFixed(2)})\n`;
    text += sc.slips.length ? fmtAcca(sc.slips[0]) : 'No scorer combination fits today.';
    const b = picks.topBuilders(picks.upcoming(ctx.leagues, 3), 3);
    if (b.length) text += '\n\n<b>🧩 Bet builders</b> (team wins + its top scorer scores)\n' + b.map((l) => `${esc(l.home)} v ${esc(l.away)}\n   ➜ <b>${esc(picks.plain(l))}</b> · ${pct(l.prob)} · @${odds(l)}`).join('\n');
    await send(ctx.chatId, text + FOOT);
  },

  async scorers(ctx) {
    const list = picks.topScorers(picks.upcoming(ctx.leagues, 3), 12);
    if (!list.length) return send(ctx.chatId, 'No scorer data for your leagues in the next 3 days.');
    const lines = ['<b>⚽ Most likely goalscorers</b> (next 3 days)'];
    for (const l of list) lines.push(`${flag(l.league)} <b>${esc(l.player)}</b> (${esc(l.team)}) · ${pct(l.prob)} · @${odds(l)}\n   ${esc(l.home)} v ${esc(l.away)}, ${l.local_day} ${l.local_time} · ${l.season_goals} goals in ${l.played} games`);
    lines.push('\n<i>Estimated odds. We can\'t see team news: check the player is starting.</i>');
    await send(ctx.chatId, lines.join('\n'));
  },

  async results(ctx) {
    const now = await withLive(data.results(), data.track());
    const r = now.results;
    const sum = r.summary || {};
    const lines = ['<b>📊 How our slips did</b> (won only if every game lands)'];
    if (!Object.keys(sum).length) lines.push('No slips settled yet.');
    for (const [k, v] of Object.entries(sum)) lines.push(`<b>${esc(k)}:</b> ${v.won}/${v.slips} won (${pct(v.hit_rate)}, expected ${pct(v.expected)}) · ₦${v.profit_per_1000 >= 0 ? '+' : ''}${v.profit_per_1000.toLocaleString()} per ₦1,000`);
    const mark = (x) => (x === true ? '✅' : x === false ? '❌' : x === 'void' ? '➖' : '⏳');
    const recent = (r.slips || []).slice(0, 6);
    if (recent.length) lines.push('\n<b>Latest slips</b>');
    for (const s of recent) {
      const pr = s.progress;
      const status = s.result === null && pr ? ` · ${pr.won}/${s.legs.length} landed, ${pr.to_play} to play` : '';
      lines.push(`${mark(s.result)} ${esc(s.name)} · ${s.day} · odds ${s.odds.toFixed(2)} · ${s.legs.map((l) => mark(l.result)).join('')}${status}`);
      for (const l of s.legs.filter((x) => x.live)) lines.push(`   🔴 ${esc(l.home)} ${l.live.score} ${esc(l.away)} (${esc(l.live.clock)}): ${esc(picks.plain(l))}`);
    }
    const sc = (now.track.scorers || []).slice(0, 8);
    if (sc.length) {
      lines.push('\n<b>Latest goalscorer picks</b>');
      for (const l of sc) lines.push(`${mark(l.result)} ${esc(l.player)} (${esc(l.home)} v ${esc(l.away)}) · ${pct(l.prob)}${l.score ? ' · ' + l.score : ''}`);
    }
    if (process.env.PUBLIC_URL) lines.push(`\nFull list: ${process.env.PUBLIC_URL}/results`);
    await send(ctx.chatId, lines.join('\n'));
  },

  async acca(ctx) { await send(ctx.chatId, fmtAcca(picks.accaOfDay(picks.today(ctx.leagues))) + FOOT); },

  async value(ctx) {
    const bets = picks.valueBets(picks.upcoming(ctx.leagues, 4)).slice(0, 12);
    if (!bets.length) return send(ctx.chatId, 'The value list is switched off: in a test on 18,266 past bets it lost money. Try /safest or /odds2.');
    const lines = ['<b>💰 Value: Over 2.5</b> (model chance × odds beats the price by 8%+)'];
    for (const v of bets) lines.push(`${flag(v.league)} ${fmtLeg(v)} · edge +${Math.round(v.edge * 100)}%`);
    lines.push('\n<i>Only Over 2.5 is used: in testing it roughly broke even (+2%) while other "value" lost money against sharp bookmaker prices. See /track.</i>');
    await send(ctx.chatId, lines.join('\n'));
  },

  async track(ctx) {
    const t = data.track().lists || {};
    const names = { best: 'Match picks', super_acca: 'Super Acca legs', safest: 'Safest legs', rollover: 'Rollover', odds2: '2 Odds legs', odds3: '3 Odds legs', long5: 'Long Shot 5 legs', long10: 'Long Shot 10 legs', value: 'Value bets' };
    const lines = ['<b>📊 Track record</b> (settled picks, ₦1,000 flat stakes)'];
    if (!Object.keys(t).length) lines.push('Nothing settled yet. Results arrive after each match day.');
    for (const [k, label] of Object.entries(names)) {
      const r = t[k];
      if (r) lines.push(`<b>${label}:</b> ${r.won}/${r.picks} won (${pct(r.hit_rate)}, expected ${pct(r.expected)}) · ₦${r.profit_per_1000 >= 0 ? '+' : ''}${r.profit_per_1000.toLocaleString()} per ₦1,000`);
    }
    await send(ctx.chatId, lines.join('\n'));
  },

  async digest(ctx) {
    if (!db.HAS_DB) return send(ctx.chatId, 'The morning digest needs the database (see the README: Vercel → Storage → Neon).');
    const on = ctx.args.toLowerCase() !== 'off';
    await db.setDigest(ctx.chatId, on);
    await send(ctx.chatId, `Morning picks ${on ? 'on' : 'off'} for this chat (around 09:00).`);
  },

  async leagues(ctx) {
    if (!db.HAS_DB) return send(ctx.chatId, 'Choosing leagues needs the database (see the README: Vercel → Storage → Neon). Until then every chat uses the default leagues.');
    await api('sendMessage', { chat_id: ctx.chatId, text: 'Tap leagues to follow or unfollow them:', reply_markup: leagueKeyboard(ctx.leagues) });
  },
};
// Tap-to-copy text plus a copy button for each code.
async function sendCodes(chatId, list) {
  const lines = ['<b>🎟 SportyBet codes</b>'];
  for (const c of list) lines.push(`\n<b>${esc(c.name)}</b>${c.odds ? ` · ${c.odds.toFixed(2)} odds` : ''}\n<code>${c.code}</code>\nUse before ${c.until}`);
  lines.push('\nTap a code to copy it, then choose Load code on SportyBet. Check the games and odds first.\n<i>No slip is a sure thing. Bet only what you can afford to lose. 18+</i>');
  await send(chatId, lines.join('\n'), { reply_markup: { inline_keyboard: list.map((c) => [{ text: `📋 Copy ${c.name}`, copy_text: { text: c.code } }, { text: 'Open SportyBet', url: c.link }]) } });
}
commands.codes = async (ctx) => {
  const list = await codes.list();
  if (!list.length) return send(ctx.chatId, 'No SportyBet codes right now. New ones are posted before the games start.');
  return sendCodes(ctx.chatId, list);
};
commands.code = commands.codes;

// Owner only. /admin KEY (once, in a private chat) lets that Telegram account post codes.
commands.admin = async (ctx) => {
  if (!ctx.private) return send(ctx.chatId, 'Send this to me in a private chat, not in a group.');
  if (ctx.args) await api('deleteMessage', { chat_id: ctx.chatId, message_id: ctx.messageId }); // don't leave the key in the chat
  if (!process.env.ADMIN_KEY || ctx.args !== process.env.ADMIN_KEY) return send(ctx.chatId, 'That key isn\'t right. Send /admin followed by your ADMIN_KEY.');
  if (!db.HAS_DB) return send(ctx.chatId, 'Codes need the database: Vercel → Storage → Neon, then redeploy.');
  await db.addAdmin(ctx.userId);
  return send(ctx.chatId, 'You can now post codes from Telegram:\n<code>/setcode BC1234 odds2</code>\n<code>/setcode BC1234 rollover 20:30 1.32</code> (first kick-off and total odds are optional)\n<code>/delcode odds2</code>\n\nSlips: ' + Object.keys(codes.SLIPS).join(', '));
};
commands.setcode = async (ctx) => {
  if (!(await db.isAdmin(ctx.userId))) return send(ctx.chatId, 'Only the owner can post codes.');
  const [code, slip, ...more] = ctx.args.split(/\s+/);
  const time = more.find((x) => x.includes(':')), odds = more.find((x) => !x.includes(':'));
  const r = await codes.post({ code, slip, time, odds });
  if (!r.ok) return send(ctx.chatId, `${esc(r.error)}\n\nExample: <code>/setcode BC1234 odds2 20:30</code>`);
  return sendCodes(ctx.chatId, [r.item]);
};
commands.delcode = async (ctx) => {
  if (!(await db.isAdmin(ctx.userId))) return send(ctx.chatId, 'Only the owner can remove codes.');
  return send(ctx.chatId, (await codes.remove(ctx.args)) ? 'Code removed.' : 'No live code for that slip. Example: /delcode odds2');
};
commands.form = async (ctx) => send(ctx.chatId, 'Team form is on each match: try /match with the team name.');
commands.commands = commands.help;

function leagueKeyboard(selected) {
  const rows = [];
  let row = [];
  for (const lg of data.leagues().leagues) {
    row.push({ text: `${selected.includes(lg.code) ? '✅' : '▫️'} ${lg.flag} ${lg.name}`, callback_data: `lg:${lg.code}` });
    if (row.length === 2) { rows.push(row); row = []; }
  }
  if (row.length) rows.push(row);
  rows.push([{ text: '↺ Defaults', callback_data: 'lg:__default' }, { text: '✔ Done', callback_data: 'lg:__done' }]);
  return { inline_keyboard: rows };
}

async function onCallback(q) {
  const chatId = q.message.chat.id;
  const code = q.data.slice(3);
  if (code === '__done') {
    const names = (await db.getLeagues(chatId)).map((c) => picks.leagueInfo(c).name).join(', ');
    await api('editMessageText', { chat_id: chatId, message_id: q.message.message_id, text: `Saved. Following: ${names}` });
  } else {
    let selected;
    if (code === '__default') { selected = picks.defaultLeagues(); await db.setLeagues(chatId, selected); } else selected = await db.toggleLeague(chatId, code);
    await api('editMessageReplyMarkup', { chat_id: chatId, message_id: q.message.message_id, reply_markup: leagueKeyboard(selected) });
  }
  await api('answerCallbackQuery', { callback_query_id: q.id });
}

async function handleUpdate(update) {
  if (update.callback_query && String(update.callback_query.data || '').startsWith('lg:')) return onCallback(update.callback_query);
  const msg = update.message;
  if (!msg || !msg.text) return;
  if (!msg.text.startsWith('/')) {
    // In private chats, answer anything that isn't a command with the command list.
    if (msg.chat.type === 'private') await send(msg.chat.id, 'Hi! Here is what I can do:\n\n' + HELP);
    return;
  }
  const [head, ...rest] = msg.text.trim().split(/\s+/);
  const name = head.slice(1).split('@')[0].toLowerCase();
  const fn = commands[name];
  if (!fn) {
    if (msg.chat.type === 'private') await send(msg.chat.id, `I don't know /${esc(name)}. Here is what I can do:\n\n${HELP}`);
    return;
  }
  const chat = msg.chat;
  await db.ensureChat(chat.id, chat.type, chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' '));
  const ctx = { chatId: chat.id, args: rest.join(' '), userId: (msg.from || {}).id, private: chat.type === 'private', messageId: msg.message_id, leagues: await db.getLeagues(chat.id) };
  await fn(ctx);
}

// ------------------------------------------------------------------ setup + digest
const COMMAND_LIST = [
  ['today', "Today's games and best picks"], ['match', 'Breakdown of one game, e.g. /match arsenal'],
  ['acca', '4 strongest picks as one slip'], ['superacca', 'Best pick from each league today'], ['longshot', 'Separate days, about 5 and 10 odds'],
  ['safest', 'Most likely picks (/safest 3)'], ['rollover', 'Safest slip at 1.30-1.50 odds'],
  ['odds2', 'About 2 odds from 1-2 games'], ['odds3', 'About 3 odds from 1-3 games'],
  ['combos', 'Win combo, scorer combo, bet builders'], ['scorers', 'Most likely goalscorers'],
  ['uefa', 'Champions League picks'], ['codes', 'SportyBet codes to copy'],
  ['results', 'How our slips did'], ['track', 'How single picks did'],
  ['leagues', "Choose this chat's leagues"], ['digest', 'Morning picks on or off'], ['help', 'All commands'],
];

async function setup(baseUrl) {
  const me = await api('getMe', {});
  const hook = await api('setWebhook', { url: `${baseUrl}/api/telegram`, secret_token: webhookSecret(),
    allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
  const cmds = await api('setMyCommands', { commands: COMMAND_LIST.map(([command, description]) => ({ command, description })) });
  const info = await api('getWebhookInfo', {});
  return { me, hook, cmds, info };
}

async function sendDigest() {
  const weekendPrep = [5, 6].includes(new Date(new Date().toLocaleString('en-US', { timeZone: picks.TZ })).getDay()); // Fri, Sat
  let sent = 0;
  for (const chat of await db.digestChats()) {
    const preds = picks.today(chat.leagues);
    if (!preds.length) continue;
    const top = preds.filter((p) => p.best_pick).map((p) => p.best_pick).sort((a, b) => b.prob - a.prob).slice(0, 5);
    let text = '<b>☀️ Good morning — today\'s top picks</b>\n' + top.map((l) => `${flag(l.league)} ${fmtLeg(l, true)}`).join('\n');
    if (weekendPrep) text += '\n\n' + fmtAcca(picks.longShot(chat.leagues, '5'));
    text += '\n\n/today for every game' + FOOT;
    try { await send(chat.chat_id, text); sent += 1; } catch (e) { console.error('Digest failed for', chat.chat_id, e.message); }
  }
  return sent;
}

module.exports = { handleUpdate, webhookSecret, setup, sendDigest, fmtMatch, fmtAcca, commands };
