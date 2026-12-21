// Add water views to data/routes.json: per track segment, is there sea or a big river/lake beside it, on which side.
// Usage: node proto/build-scenery.mjs   (run after build-routes.mjs, which rewrites routes.json without them)
// Downloads OSM water near the tracks into proto/cache/water.json when missing.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { overpass } from './overpass.mjs';
import { distKm, bearing, sideTo, VIEW } from './lib.mjs';

const cacheFile = new URL('cache/water.json', import.meta.url);
const routesFile = new URL('../data/routes.json', import.meta.url);
const routes = JSON.parse(readFileSync(routesFile, 'utf8'));

if (!existsSync(cacheFile)) {
  // Track corridor as runs of points ~1 km apart; a ~1 km grid cell already covered ends the run.
  // Each run is its own `around` line: one list for everything would also cover the gaps between legs.
  const seen = new Set(), runs = [];
  for (const l of Object.values(routes.legs)) {
    let last = null, run = [];
    for (const p of l.p) {
      if (last && distKm(last, p) < 1 && p !== l.p.at(-1)) continue;
      last = p;
      const cell = `${Math.round(p[0] * 100)},${Math.round(p[1] * 80)}`;
      if (seen.has(cell)) { if (run.length) runs.push(run); run = []; continue; }
      seen.add(cell); run.push(p);
    }
    if (run.length) runs.push(run);
  }
  const elements = new Map(), chunks = [[]];
  for (const r of runs) { if (chunks.at(-1).flat().length > 150) chunks.push([]); chunks.at(-1).push(r); }
  mkdirSync(new URL('cache/water/', import.meta.url), { recursive: true });
  for (const [i, chunk] of chunks.entries()) {
    const part = new URL(`cache/water/${i}.json`, import.meta.url); // a failed run resumes here
    if (!existsSync(part)) {
      const around = (r, kind, filter) => chunk.map(run => `${kind}${filter}(around:${r},${run.flat().join(',')});`).join('');
      const q = `[out:json][timeout:300];(${around(3000, 'way', '["natural"="coastline"]')}` +
        `${around(1500, 'nwr', '["natural"="water"]')}${around(1500, 'nwr', '["waterway"="riverbank"]')});out tags geom;`;
      console.log(`water ${i + 1}/${chunks.length}...`);
      writeFileSync(part, await overpass(q));
    }
    for (const e of JSON.parse(readFileSync(part, 'utf8')).elements) elements.set(`${e.type}${e.id}`, e);
  }
  writeFileSync(cacheFile, JSON.stringify({ elements: [...elements.values()] }));
}
const water = JSON.parse(readFileSync(cacheFile, 'utf8')).elements;

// Water edges as points <= 100 m apart in a ~1 km grid. Coastline = sea; water polygons count when big.
// shortcut: "big" = bounding box over 1 km across, so a long narrow stream counts too; ponds and small
// reservoirs drop out. Upgrade to a real width test if users report streams as river views.
const RANGE = { sea: 2, lake: 1 }; // km from the track; hills, noise walls and buildings are not considered
const grid = new Map(), cellOf = (la, lo) => `${Math.floor(la / 0.01)},${Math.floor(lo / 0.0125)}`;
let used = { sea: 0, lake: 0 }, dropped = 0;
for (const e of water) {
  const kind = e.tags?.natural === 'coastline' ? 'sea' : 'lake';
  if (e.tags?.water === 'wastewater') { dropped++; continue; }
  const lines = (e.type === 'relation' ? (e.members || []).map(m => m.geometry) : [e.geometry]).filter(Boolean)
    .map(g => g.map(p => [p.lat, p.lon]));
  const all = lines.flat();
  if (!all.length) continue;
  if (kind === 'lake') {
    const la = all.map(p => p[0]), lo = all.map(p => p[1]);
    if (distKm([Math.min(...la), Math.min(...lo)], [Math.max(...la), Math.max(...lo)]) < 1) { dropped++; continue; }
  }
  used[kind]++;
  for (const line of lines) for (let i = 0; i < line.length; i++) {
    const a = line[i], b = line[i + 1] || a, n = Math.max(1, Math.ceil(distKm(a, b) / 0.1));
    for (let j = 0; j < (b === a ? 1 : n); j++) {
      const p = [a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n], c = cellOf(...p);
      if (!grid.has(c)) grid.set(c, []);
      grid.get(c).push([p[0], p[1], kind]);
    }
  }
}
console.log(`water: ${used.sea} coastline ways, ${used.lake} big rivers/lakes, ${dropped} small dropped`);

// Per segment: which side water is on, sampled every 250 m. Water within 26° of the track axis
// (a bridge ahead) doesn't count; a side is set when at least half the samples see water there.
function sides(p, heading) {
  const [ci, cj] = cellOf(...p).split(',').map(Number), seen = { sea: { L: 0, R: 0 }, lake: { L: 0, R: 0 } };
  for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) for (const w of grid.get(`${ci + di},${cj + dj}`) || []) {
    const kind = w[2];
    if (seen[kind].L && seen[kind].R) continue;
    if (distKm(p, w) > RANGE[kind]) continue;
    const s = sideTo(bearing(p, w), heading);
    if (s.across >= 0.9) seen[kind][s.side] = 1; // 64°+ off the axis: a bridge ahead only counts once alongside
  }
  return seen;
}
let km = { seaL: 0, seaR: 0, lakeL: 0, lakeR: 0 };
for (const leg of Object.values(routes.legs)) {
  const tunnel = new Set();
  for (const [i, j] of leg.t) for (let k = i; k <= j; k++) tunnel.add(k);
  const bits = [];
  for (let k = 0; k + 1 < leg.p.length; k++) {
    const a = leg.p[k], b = leg.p[k + 1], len = distKm(a, b), n = Math.max(1, Math.round(len / 0.25));
    if (tunnel.has(k)) { bits.push(0); continue; }
    const count = { seaL: 0, seaR: 0, lakeL: 0, lakeR: 0 }, heading = bearing(a, b);
    for (let j = 0; j < n; j++) {
      const f = (j + 0.5) / n, s = sides([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], heading);
      for (const kind of ['sea', 'lake']) for (const side of ['L', 'R']) count[kind + side] += s[kind][side];
    }
    let m = 0;
    for (const k2 in VIEW) if (count[k2] * 2 >= n) { m |= VIEW[k2]; km[k2] += len; }
    bits.push(m);
  }
  leg.w = [];
  bits.forEach((m, k) => {
    if (!m) return;
    const last = leg.w.at(-1);
    if (last && last[1] === k - 1 && last[2] === m) last[1] = k; else leg.w.push([k, k, m]);
  });
  if (!leg.w.length) delete leg.w;
}
routes.scenery = { built: new Date().toISOString().slice(0, 10), range_km: RANGE };
const json = JSON.stringify(routes);
writeFileSync(routesFile, json);
console.log(`segments beside water (km, legs overlap): ${Object.entries(km).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', ')}; ` +
  `routes.json ${(json.length / 1024).toFixed(0)} KB`);
