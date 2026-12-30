// Lists every template so Vercel's bundler ships them with the function.
// If you add a template, add a line here.
const fs = require('fs');
const path = require('path');

let found = 0;
try {
  found = [
    fs.readFileSync(path.join(__dirname, '..', 'views', 'accas.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'admin-telegram.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'bot.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'longshot.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'codes.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'admin-codes.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'codes.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'combos.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'error.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'fixtures.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'guide.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'leagues.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'match.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'acca.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'bar.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'foot.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'head.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'pickline.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'teamline.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'results.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'rollover.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'safest.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'super.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'targets.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'uefa.ejs')).length,
    fs.readFileSync(path.join(__dirname, '..', 'views', 'value.ejs')).length,
  ].length;
} catch (e) {
  console.error('Missing template:', e.message);
}
module.exports = found;
