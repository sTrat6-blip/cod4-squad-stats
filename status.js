// Ask the dedicated server on this PC what it is doing and write docs/data/status.json for the site.
// The file is only rewritten when something changes, or every 30 min as a heartbeat, to keep pushes rare.
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');

const here = __dirname;
const file = path.join(here, 'docs', 'data', 'status.json');
const HEARTBEAT_MS = 30 * 60 * 1000;
const MODES = { war: 'Team Deathmatch', dm: 'Free-for-all', dom: 'Domination', sd: 'Search & Destroy', sab: 'Sabotage', koth: 'Headquarters' };
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(here, 'aliases.json'), 'utf8').replace(/^\uFEFF/, '')); } catch {}

function query() {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const done = (r) => { clearTimeout(timer); try { sock.close(); } catch {} resolve(r); };
    const timer = setTimeout(() => done(null), 3000);
    sock.on('error', () => done(null));
    sock.on('message', (m) => done(m.toString('latin1')));
    sock.send(Buffer.concat([Buffer.from([255, 255, 255, 255]), Buffer.from('getstatus')]), 28960, '127.0.0.1');
  });
}

const serverDir = path.join(here, '..', 'CoD4 Server', 'server');
const read = (f) => { try { return fs.readFileSync(f, 'latin1'); } catch { return ''; } };
// Only rotation and limit lines are ever read from server.cfg: it also holds the passwords.
const conf = read(path.join(serverDir, 'main', 'server.cfg'));
const setting = (name) => (conf.match(new RegExp('^set ' + name + '\\s+"?([^"\\r\\n]*)"?', 'm')) || [])[1];
const pretty = (m) => (m || '').replace(/^mp_/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const modeName = (g) => MODES[g] || g || '';
const clean = (n) => n.replace(/\^\d/g, '').trim();
const canon = (n) => (cfg.aliases || {})[clean(n)] || clean(n);
const dropped = (n) => (cfg.drop || []).includes(n);

// Kills and deaths per player, for each match in the dedicated server's log.
function logMatches() {
  const matches = [];
  let m = null;
  for (const line of read(path.join(serverDir, 'home', 'main', 'games_mp.log')).split(/\r?\n/)) {
    const body = (line.match(/^\s*\d+:\d+\s+(.*)$/) || [])[1];
    if (!body) continue;
    if (body.startsWith('InitGame:')) {
      const parts = body.slice(9).trim().split('\\').slice(1);
      const kv = {};
      for (let i = 0; i + 1 < parts.length; i += 2) kv[parts[i]] = parts[i + 1];
      matches.push(m = { gametype: kv.g_gametype, map: kv.mapname, players: {} });
      continue;
    }
    const f = body.split(';');
    if (!m || f[0] !== 'K' || f.length < 13) continue;
    const at = (n) => (m.players[canon(n)] ||= { name: canon(n), kills: 0, deaths: 0 });
    at(f[4]).deaths++;
    if (f[6] !== '-1' && f[8] && clean(f[8]) !== clean(f[4])) at(f[8]).kills++;
  }
  return matches;
}

function nextInRotation(gametype, map) {
  const steps = [...(setting('sv_mapRotation') || '').matchAll(/gametype (\w+) map (\w+)/g)].map((s) => ({ gametype: s[1], map: s[2] }));
  let i = steps.findIndex((s) => s.map === map && s.gametype === gametype);
  if (i < 0) i = steps.findIndex((s) => s.map === map);
  const n = i < 0 ? null : steps[(i + 1) % steps.length];
  return n ? { mode: modeName(n.gametype), map: pretty(n.map) } : null;
}

function lastMatch(matches) {
  // The newest entry is the match in progress, so look at the ones before it.
  for (const m of matches.slice(0, -1).reverse()) {
    const top = Object.values(m.players).filter((p) => !dropped(p.name)).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    if (top.some((p) => p.kills > 0)) return { mode: modeName(m.gametype), map: pretty(m.map), top: top.slice(0, 3) };
  }
  return null;
}

function parse(reply) {
  const matches = logMatches();
  if (!reply) return { online: false, count: 0, players: [], last: lastMatch(matches.concat({})) };
  const lines = reply.split('\n');
  const parts = (lines[1] || '').split('\\').slice(1);
  const vars = {};
  for (let i = 0; i < parts.length; i += 2) vars[parts[i]] = parts[i + 1];
  const g = vars.g_gametype;
  const current = matches[matches.length - 1];
  const tally = current && current.map === vars.mapname ? current.players : {};
  const all = lines.slice(2).map((l) => l.match(/^(-?\d+) (\d+) "(.*)"/)).filter(Boolean);
  const players = all.map(([, score, ping, raw]) => {
    const name = canon(raw);
    return { name, score: +score, ping: +ping, kills: (tally[name] || {}).kills || 0, deaths: (tally[name] || {}).deaths || 0 };
  }).filter((p) => !dropped(p.name)).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return {
    online: true, mode: modeName(g), map: pretty(vars.mapname), count: all.length, max: +vars.sv_maxclients || 0,
    scoreLimit: +setting('scr_' + g + '_scorelimit') || 0, timeLimit: +setting('scr_' + g + '_timelimit') || 0,
    next: nextInRotation(g, vars.mapname), players, last: lastMatch(matches),
  };
}

query().then((reply) => {
  const now = parse(reply);
  let old = {};
  try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const { at, ...before } = old;
  const age = Date.now() - Date.parse(at);
  if (JSON.stringify(before) === JSON.stringify(now) && age < HEARTBEAT_MS) return;
  // Scores and pings move all the time. On their own they wait for a 9 min gap, to stay under GitHub Pages' build limit.
  const steady = (s) => JSON.stringify({ ...s, players: (s.players || []).map((p) => p.name || p) });
  if (steady(before) === steady(now) && age < 9 * 60 * 1000) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...now, at: new Date().toISOString() }));
  console.log('status changed');
});
