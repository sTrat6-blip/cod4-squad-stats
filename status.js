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

function parse(reply) {
  if (!reply) return { online: false, mode: '', map: '', count: 0, players: [] };
  const lines = reply.split('\n');
  const parts = (lines[1] || '').split('\\').slice(1);
  const vars = {};
  for (let i = 0; i < parts.length; i += 2) vars[parts[i]] = parts[i + 1];
  const names = lines.slice(2).map((l) => (l.match(/"(.*)"/) || [])[1]).filter((n) => n !== undefined)
    .map((n) => n.replace(/\^\d/g, '').trim());
  const players = names.map((n) => (cfg.aliases || {})[n] || n).filter((n) => !(cfg.drop || []).includes(n)).sort();
  // Map and mode are left blank on an empty server, so the rotation alone doesn't cause pushes.
  const busy = names.length > 0;
  const map = busy ? (vars.mapname || '').replace(/^mp_/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  const mode = busy ? MODES[vars.g_gametype] || vars.g_gametype || '' : '';
  return { online: true, mode, map, count: names.length, players };
}

query().then((reply) => {
  const now = parse(reply);
  let old = {};
  try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const { at, ...before } = old;
  if (JSON.stringify(before) === JSON.stringify(now) && Date.now() - Date.parse(at) < HEARTBEAT_MS) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...now, at: new Date().toISOString() }));
  console.log('status changed');
});
