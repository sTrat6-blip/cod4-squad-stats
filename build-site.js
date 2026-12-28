// Build the static site in docs/ from page/index.html + datasets/*.json.
// data/updated.json only changes when the stats change, so publish.ps1 pushes only real updates.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const here = __dirname;
const docs = path.join(here, 'docs');
const dataDir = path.join(docs, 'data');
fs.mkdirSync(dataDir, { recursive: true });

// Page: drop the dashboard-only meta lines, keep styles, markup and scripts.
const page = fs.readFileSync(path.join(here, 'page', 'index.html'), 'utf8')
  .replace(/^﻿/, '')
  .replace(/<meta name="dash-[^"]+"[^>]*>\s*/g, '');
const shell = fs.readFileSync(path.join(here, 'site-shell.html'), 'utf8');
fs.writeFileSync(path.join(docs, 'index.html'), shell.replace('<!--PAGE-->', page));
fs.writeFileSync(path.join(docs, '.nojekyll'), '');

// Data: copy rows only (the code provenance stays in the repo itself).
const hash = crypto.createHash('sha256');
let matches = 0;
for (const id of ['player_matches', 'head_to_head', 'weapons']) {
  const { rows } = JSON.parse(fs.readFileSync(path.join(here, 'datasets', id + '.json'), 'utf8'));
  const text = JSON.stringify({ rows });
  hash.update(text);
  fs.writeFileSync(path.join(dataDir, id + '.json'), text);
  if (id === 'player_matches') matches = new Set(rows.map((r) => r.match)).size;
}
// Monitoring: note every gamertag seen for the first time, and every returning player, in publish.log.
const seenFile = path.join(here, 'seen-players.json');
const logFile = path.join(here, 'publish.log');
const pm = JSON.parse(fs.readFileSync(path.join(here, 'datasets', 'player_matches.json'), 'utf8')).rows;
const now = {};
for (const r of pm) now[r.player] = r.tag || '';
let seen = null;
try { seen = JSON.parse(fs.readFileSync(seenFile, 'utf8')); } catch {}
if (seen) {
  const stamp = new Date().toISOString().slice(0, 19);
  const notes = [];
  for (const [n, tag] of Object.entries(now)) {
    if (!(n in seen)) notes.push(`NEW PLAYER: "${n}" (check if it's someone's other name; merge in aliases.json)`);
    else if (tag === 'back' && seen[n] !== 'back') notes.push(`RETURNING: "${n}"`);
  }
  if (notes.length) fs.appendFileSync(logFile, notes.map((x) => `${stamp}  ${x}\n`).join(''));
  notes.forEach((x) => console.log(x));
}
fs.writeFileSync(seenFile, JSON.stringify(now, null, 1));

const digest = hash.digest('hex').slice(0, 16);
const stampFile = path.join(dataDir, 'updated.json');
let old = {};
try { old = JSON.parse(fs.readFileSync(stampFile, 'utf8')); } catch {}
if (old.hash !== digest) {
  fs.writeFileSync(stampFile, JSON.stringify({ at: new Date().toISOString(), hash: digest, matches }));
  console.log(`stats changed: ${matches} matches`);
} else {
  console.log('stats unchanged');
}
