// Parse one or more CoD4 games_mp.log files into dashboard data.
// Usage: node parse-log.js <log> [<log> ...]   -> writes data.json next to this script
// Aliases: aliases.json maps raw player name -> canonical name (edit it, then re-run).
const fs = require('fs');
const path = require('path');

const here = __dirname;
const logs = process.argv.slice(2);
if (!logs.length) { console.error('usage: node parse-log.js <games_mp.log> [...]'); process.exit(1); }

let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(here, 'aliases.json'), 'utf8')); } catch {}
const aliases = cfg.aliases || {};
const dropped = new Set(cfg.drop || []);
const squad = new Set(cfg.squad || []);
const realNames = cfg.realNames || {};
const liveFrom = cfg.liveFromRawMatch || Infinity;   // raw match number (counting every InitGame across logs) where the live site began
const newUnder = cfg.newPlayerUnder || 5;            // "New" tag below this many matches; "Back" until this many live-era matches
let rawCount = 0;
// Camping: a "stay" is time spent within `radius` game units (about 1 inch each) of where it began.
// A stay of `minSeconds` or more counts as camping. Objective modes are left out, since holding a flag isn't camping.
const camp = { radius: 200, minSeconds: 10, ...(cfg.camping || {}) };
const CAMP_MODES = new Set(['war', 'dm']);

function campStats(samples, killTimes) {
  if (!samples || !samples.length) return null;
  samples.sort((a, b) => a.t - b.t);
  const stays = [];
  let start = null, anchor = null, last = null;
  const close = () => { if (start) stays.push({ from: start.t, to: last.t }); };
  for (const s of samples) {
    const far = anchor && Math.hypot(s.x - anchor.x, s.y - anchor.y) > camp.radius;
    const gap = last && s.t - last.t > 3;          // died or lost track: the stay ends
    if (!anchor || far || gap) { close(); start = s; anchor = s; }
    last = s;
  }
  close();
  const campStays = stays.filter(st => st.to - st.from >= camp.minSeconds);
  const campKills = killTimes.filter(t => stays.some(st => t >= st.from + camp.minSeconds && t <= st.to + 1)).length;
  return {
    tracked_s: samples.length,
    camp_s: campStays.reduce((n, st) => n + (st.to - st.from), 0),
    longest_stay_s: stays.reduce((n, st) => Math.max(n, st.to - st.from), 0),
    low_s: samples.filter(s => s.stance === 'crouch' || s.stance === 'prone').length,
    camp_kills: campKills,
  };
}
const canon = raw => { const n = raw.trim(); return aliases[n] || n; };

const MODE = { war: 'TDM', dm: 'FFA', dom: 'Domination', koth: 'HQ', sd: 'S&D', sab: 'Sabotage' };
const prettyMap = m => m.replace(/^mp_/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
const prettyWeapon = w => w.replace(/_mp$/, '');

const matches = [];
const guidNames = {}; // guid -> Set of raw names (for alias hints)

for (const file of logs) {
  const lines = fs.readFileSync(file, 'latin1').split(/\r?\n/);
  let m = null;
  const finish = () => {
    if (!m) return;
    const humans = Object.values(m.players).filter(p => p.kills + p.deaths > 0 && !dropped.has(p.name));
    if (humans.length >= 2 && m.events.length) matches.push(m);
    m = null;
  };
  for (const line of lines) {
    const mm = line.match(/^\s*(\d+):(\d+)\s+(.*)$/);
    if (!mm) continue;
    const t = (+mm[1]) * 60 + (+mm[2]);
    const body = mm[3];
    if (body.startsWith('InitGame:')) {
      finish();
      const kv = {}; const parts = body.slice(9).trim().split('\\').slice(1);
      for (let i = 0; i + 1 < parts.length; i += 2) kv[parts[i]] = parts[i + 1];
      m = { raw: ++rawCount, file: path.basename(path.dirname(file)), gametype: kv.g_gametype, mode: MODE[kv.g_gametype] || kv.g_gametype,
            map: prettyMap(kv.mapname || '?'), players: {}, events: [], completed: false, duration: 0 };
      continue;
    }
    if (!m) continue;
    m.duration = Math.max(m.duration, t);
    if (body.startsWith('ExitLevel')) { m.completed = true; continue; }
    if (body.startsWith('ShutdownGame')) { continue; }
    const f = body.split(';');
    const slotKey = (slot, name) => slot + '|' + name.trim();
    const player = (slot, name, guid) => {
      const k = slotKey(slot, name);
      if (!m.players[k]) m.players[k] = { name: canon(name), raw: name.trim(), team: null, kills: 0, deaths: 0, suicides: 0, headshots: 0, pos: [], killTimes: [] };
      if (guid) (guidNames[guid] ||= new Set()).add(name.trim());
      return m.players[k];
    };
    if (f[0] === 'P' && f.length >= 7) {
      // P;slot;name;x;y;z;stance  (written by the campstats server script; a name may itself contain ';')
      const [x, y, z, stance] = f.slice(-4);
      const name = f.slice(2, -4).join(';');
      if (name) player(f[1], name, '').pos.push({ t, x: +x, y: +y, z: +z, stance });
    } else if (f[0] === 'D' && f.length >= 13) {
      // D;guidV;slotV;teamV;nameV;guidA;slotA;teamA;nameA;weapon;dmg;mod;loc
      const v = player(f[2], f[4], f[1]); if (f[3]) v.team = f[3];
      if (f[6] !== '-1' && f[8]) { const a = player(f[6], f[8], f[5]); if (f[7] && f[7] !== 'world') a.team = f[7]; }
    } else if (f[0] === 'K' && f.length >= 13) {
      // K;guidV;slotV;teamV;nameV;guidA;slotA;teamA;nameA;weapon;dmg;mod;loc
      const v = player(f[2], f[4], f[1]); if (f[3]) v.team = f[3];
      const world = f[6] === '-1' || !f[8];
      const self = !world && f[6] === f[2] && f[8].trim() === f[4].trim();
      let a = null;
      if (!world) { a = player(f[6], f[8], f[5]); if (f[7] && f[7] !== 'world') a.team = f[7]; }
      v.deaths++;
      if (world || self) v.suicides++;
      else { a.kills++; a.killTimes.push(t); if (f[12] === 'head') a.headshots++; }
      m.events.push({ t, v: slotKey(f[2], f[4]), a: (world || self) ? null : slotKey(f[6], f[8]),
                      w: prettyWeapon(f[9]), mod: f[11], head: f[12] === 'head' });
    }
  }
  finish();
}

// ---- Per-match results ----
const out = { generated: new Date().toISOString(), sources: logs.map(l => path.resolve(l)), matches: [] };
matches.forEach((m, i) => {
  // Kill streaks (per slot, reset on death)
  const streak = {}, best = {};
  for (const e of m.events) {
    if (e.a) { streak[e.a] = (streak[e.a] || 0) + 1; best[e.a] = Math.max(best[e.a] || 0, streak[e.a]); }
    streak[e.v] = 0;
  }
  const ps = Object.entries(m.players).filter(([, p]) => p.kills + p.deaths > 0);
  // Winner
  let winners = new Set(), teams = null, decided = false;
  if (m.gametype === 'dm') {
    const top = Math.max(...ps.map(([, p]) => p.kills));
    if (top > 0) { ps.filter(([, p]) => p.kills === top).forEach(([k]) => winners.add(k)); decided = true; }
  } else if (m.gametype === 'war') {
    teams = {};
    for (const [, p] of ps) if (p.team) teams[p.team] = (teams[p.team] || 0) + p.kills;
    const tn = Object.keys(teams);
    if (tn.length === 2 && teams[tn[0]] !== teams[tn[1]]) {
      const win = teams[tn[0]] > teams[tn[1]] ? tn[0] : tn[1];
      ps.filter(([, p]) => p.team === win).forEach(([k]) => winners.add(k)); decided = true;
    }
  }
  out.matches.push({
    n: i + 1, raw: m.raw, live: m.raw >= liveFrom, mode: m.mode, map: m.map, completed: m.completed, duration: m.duration, decided, teams,
    players: ps.map(([k, p]) => ({ name: p.name, raw: p.raw, team: p.team, kills: p.kills, deaths: p.deaths,
      suicides: p.suicides, headshots: p.headshots, streak: best[k] || 0, won: decided ? winners.has(k) : null,
      camp: CAMP_MODES.has(m.gametype) ? campStats(p.pos, p.killTimes) : null })),
    kills: m.events.filter(e => e.a).map(e => ({ t: e.t, a: m.players[e.a].name, v: m.players[e.v].name, w: e.w, h: e.head ? 1 : 0 })),
  });
});

// ---- Dashboard datasets: {rows, meta} JSON with this script's own code as provenance ----
const dsDir = path.join(here, 'datasets'); fs.mkdirSync(dsDir, { recursive: true });
const meta = [
  { label: 'parse-log.js', value: fs.readFileSync(__filename, 'utf8'), type: 'code', lang: 'javascript' },
  { label: 'aliases.json', value: JSON.stringify(cfg, null, 2), type: 'code', lang: 'json' },
  { label: 'Input', value: logs.map(l => path.basename(path.dirname(l)) + '/' + path.basename(l)).join(', ') },
  { label: 'Rules', value: 'A match counts if 2+ kept players got a kill or death. Suicides and falls count as deaths, not kills. Winner: most kills (FFA), team with more kills (TDM), worked out with every player in the match; other modes have no winner. Dropped players get no rows, but their kills still count as deaths for the players they killed.' },
];
const yn = b => (b ? 'yes' : 'no');
// Who is in the current squad, and who gets a New / Back tag.
const stats = {};
for (const m of out.matches) for (const p of m.players) {
  if (dropped.has(p.name)) continue;
  const s = (stats[p.name] ||= { total: 0, old: 0, live: 0 });
  s.total++; if (m.live) s.live++; else s.old++;
}
const inSquad = new Set(Object.keys(stats).filter(n => squad.has(n) || stats[n].live > 0));
const tagOf = {};
for (const [n, s] of Object.entries(stats)) {
  // New: a gamertag first seen after the live site began, still under `newUnder` matches.
  // Back: an old-squad player who has returned, until they have `newUnder` live-era matches.
  tagOf[n] = s.old === 0 && s.total < newUnder ? 'new'
    : (!squad.has(n) && s.old > 0 && s.live > 0 && s.live < newUnder ? 'back' : '');
}
const write = (name, rows) => fs.writeFileSync(path.join(dsDir, name + '.json'), JSON.stringify({ rows, meta }));
write('player_matches', out.matches.flatMap(m => m.players.filter(p => !dropped.has(p.name)).map(p => ({
  match: m.n, mode: m.mode, map: m.map, finished: yn(m.completed), player: p.name, squad: yn(inSquad.has(p.name)),
  tag: tagOf[p.name] || '', real_name: realNames[p.name] || '', team: p.team || '',
  kills: p.kills, deaths: p.deaths, suicides: p.suicides, headshots: p.headshots, best_streak: p.streak,
  result: p.won === null ? 'n/a' : p.won ? 'win' : 'loss',
  tracked_s: p.camp ? p.camp.tracked_s : null, camp_s: p.camp ? p.camp.camp_s : null,
  longest_stay_s: p.camp ? p.camp.longest_stay_s : null, low_s: p.camp ? p.camp.low_s : null,
  camp_kills: p.camp ? p.camp.camp_kills : null }))));
const h2h = {}, wpn = {};
for (const m of out.matches) for (const k of m.kills) {
  if (dropped.has(k.a)) continue;
  if (!dropped.has(k.v)) { const hk = k.a + '\u0000' + k.v; h2h[hk] = (h2h[hk] || 0) + 1; }
  const wk = k.a + '\u0000' + k.w; (wpn[wk] ||= { kills: 0, headshots: 0 }); wpn[wk].kills++; wpn[wk].headshots += k.h;
}
write('head_to_head', Object.entries(h2h).map(([k, n]) => { const [killer, victim] = k.split('\u0000');
  return { killer, victim, kills: n, killer_squad: yn(inSquad.has(killer)), victim_squad: yn(inSquad.has(victim)) }; }));
write('weapons', Object.entries(wpn).map(([k, v]) => { const [player, weapon] = k.split('\u0000');
  return { player, squad: yn(inSquad.has(player)), weapon, kills: v.kills, headshots: v.headshots }; }));
for (const f of fs.readdirSync(dsDir)) console.log('dataset', f, fs.statSync(path.join(dsDir, f)).size, 'bytes');

out.guidAliases =Object.fromEntries(Object.entries(guidNames).filter(([, s]) => s.size > 1).map(([g, s]) => [g.slice(0, 8), [...s]]));
fs.writeFileSync(path.join(here, 'data.json'), JSON.stringify(out));
const names = new Set(out.matches.flatMap(m => m.players.map(p => p.name)));
console.log(`matches kept: ${out.matches.length} (of ${matches.length} with 2+ players)`);
console.log(`kills: ${out.matches.reduce((s, m) => s + m.kills.length, 0)}, players: ${names.size}`);
console.log('modes:', Object.entries(out.matches.reduce((a, m) => (a[m.mode] = (a[m.mode] || 0) + 1, a), {})));
console.log('decided:', out.matches.filter(m => m.decided).length, 'completed:', out.matches.filter(m => m.completed).length);
console.log('guid -> multiple names:', out.guidAliases);
