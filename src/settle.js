// Run by the update workflow just before the Python engine: saves results the live feed already has
// into data/picks_log.json, so the saved record matches what the Results page showed.
// Anything the feed can't confirm is left for the engine.
const fs = require('fs');
const path = require('path');
const { loader } = require('./live');

async function settleLog(file) {
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  const fill = await loader(rows);
  let n = 0;
  for (const row of rows) {
    if (row.result !== null) continue;
    const done = fill(row);
    if (done.result === true || done.result === false) { row.result = done.result; row.score = done.score; n += 1; }
  }
  if (n) fs.writeFileSync(file, JSON.stringify(rows));
  return n;
}

module.exports = { settleLog };

if (require.main === module) {
  settleLog(path.join(__dirname, '..', 'data', 'picks_log.json'))
    .then((n) => console.log(`Settled ${n} picks from the live feed`))
    .catch((e) => { console.error('Live settling skipped:', e.message); });
}
