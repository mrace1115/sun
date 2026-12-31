// Road tunnels of South Korea for the car mode -> data/tunnels.json (OpenStreetMap, ODbL).
// Kakao's directions don't say where a route runs through a tunnel.
// Usage: node proto/build-tunnels.mjs   (downloads into proto/cache/tunnels.json when missing)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { overpass } from './overpass.mjs';
import { distKm, simplify } from './lib.mjs';

const MIN_KM = 0.1; // shorter ones are under ~7 seconds of driving
const cacheFile = new URL('cache/tunnels.json', import.meta.url);
if (!existsSync(cacheFile)) {
  writeFileSync(cacheFile, await overpass('[out:json][timeout:300];way["highway"~"^(motorway|trunk|primary|secondary|tertiary|' +
    'unclassified|residential)(_link)?$"]["tunnel"="yes"](33,124.5,38.65,131);out tags geom;'));
}
const japan = p => p.lat < 34.75 && p.lon > 128.9; // Tsushima and Kyushu fall inside the box
const ways = JSON.parse(readFileSync(cacheFile, 'utf8')).elements.filter(e => !japan(e.geometry[0]))
  .map(e => ({ name: e.tags.name || '', pts: e.geometry.map(p => [p.lat, p.lon]) }));

// One tunnel is often several ways (lane changes): total the length over ways that share an end point
const lengthOf = pts => pts.reduce((km, p, i) => i ? km + distKm(pts[i - 1], p) : 0, 0);
const group = ways.map((_, i) => i), root = i => group[i] === i ? i : (group[i] = root(group[i])), ends = new Map();
ways.forEach((w, i) => { for (const p of [w.pts[0], w.pts.at(-1)]) {
  const k = p.join(); if (ends.has(k)) group[root(i)] = root(ends.get(k)); else ends.set(k, i);
} });
const total = {};
ways.forEach((w, i) => { w.km = lengthOf(w.pts); total[root(i)] = (total[root(i)] || 0) + w.km; });

// Long underground expressways (서부간선지하도로, 신월여의지하도로) lie right below a surface road, so position
// cannot tell the two apart. Kakao gives them a name of their own, which roadLegs() goes by instead.
const byName = (w, i) => /지하도로$/.test(w.name) && total[root(i)] > 5;
const kept = ways.filter((w, i) => total[root(i)] >= MIN_KM && !byName(w, i));
// Each tunnel: [lat, lon, dLat, dLon, ...] in 1e-5 degrees (~1 m), the first point absolute, then steps
const tunnels = kept.map(w => simplify(w.pts, w.pts.slice(1).map(() => true)).p.flatMap((p, i, all) =>
  [0, 1].map(k => Math.round(p[k] * 1e5) - (i ? Math.round(all[i - 1][k] * 1e5) : 0))));
const json = JSON.stringify({ built: new Date().toISOString().slice(0, 10), source: '© OpenStreetMap contributors (ODbL)', tunnels });
writeFileSync(new URL('../data/tunnels.json', import.meta.url), json);
console.log(`${ways.length} tunnel ways, kept ${kept.length} (${kept.reduce((n, w) => n + w.km, 0).toFixed(0)} km); ` +
  `left to Kakao's road name: ${[...new Set(ways.filter(byName).map(w => w.name))].join(', ')}; ` +
  `tunnels.json ${(json.length / 1024).toFixed(0)} KB`);
