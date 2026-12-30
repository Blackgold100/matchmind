// Site navigation: the sidebar on computers, the bottom tab bar and "More" menu on phones.
const NAV = [
  { group: 'Picks', items: [
    ['/', 'fixtures', 'Today'], ['/accas', 'stack', 'All slips'], ['/codes', 'ticket', 'SportyBet codes'], ['/super-acca', 'trophy', 'Super Acca'],
    ['/safest-acca', 'shield', 'Safest Acca'], ['/rollover', 'rollover', 'Rollover'], ['/odds', 'bolt', '2 & 3 Odds'], ['/combos', 'combos', 'Combos & scorers'], ['/long-shot', 'rocket', 'Long shots'],
    ['/uefa', 'europe', 'UEFA Picks'],
  ] },
  { group: 'Track', items: [['/results', 'results', 'Results']] },
  { group: 'Settings', items: [['/leagues', 'leagues', 'My leagues'], ['/how-it-works', 'help', 'How it works'], ['/bot', 'telegram', 'Telegram bot']] },
];
// The four always-visible tabs on phones; everything else sits under "More".
const TABS = [['/', 'fixtures', 'Today'], ['/accas', 'stack', 'Slips'], ['/combos', 'combos', 'Combos'], ['/results', 'results', 'Results']];

function activeFor(path) {
  return (href) => (href === '/' ? path === '/' : path === href || path.startsWith(href + '/'));
}

module.exports = { NAV, TABS, activeFor };
