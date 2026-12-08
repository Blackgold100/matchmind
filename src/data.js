// Loads the JSON files the Python engine writes to /data (refreshed by GitHub Actions).
// Paths are written out in full so Vercel's bundler ships the files with the function.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data');
const FILES = {
  predictions: path.join(__dirname, '..', 'data', 'predictions.json'),
  leagues: path.join(__dirname, '..', 'data', 'leagues.json'),
  track: path.join(__dirname, '..', 'data', 'track.json'),
  backtest: path.join(__dirname, '..', 'data', 'backtest.json'),
  meta: path.join(__dirname, '..', 'data', 'meta.json'),
  results: path.join(__dirname, '..', 'data', 'results.json'),
};
const EMPTY = { predictions: [], leagues: { default: [], leagues: [] }, track: { lists: {}, recent: [], scorers: [] }, backtest: {}, meta: {}, results: { summary: {}, slips: [] } };

const cache = {};
function load(name) {
  const file = FILES[name];
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch (e) { return EMPTY[name]; }
  if (!cache[name] || cache[name].mtime !== mtime) {
    try { cache[name] = { mtime, value: JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (e) {
      console.error(`Could not read ${file}:`, e.message);
      return EMPTY[name];
    }
  }
  return cache[name].value;
}

module.exports = {
  DIR,
  predictions: () => load('predictions'),
  leagues: () => load('leagues'),
  track: () => load('track'),
  backtest: () => load('backtest'),
  meta: () => load('meta'),
  results: () => load('results'),
};
